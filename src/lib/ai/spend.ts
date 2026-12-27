import { getB2bConfig } from '@/lib/b2b/config'
import { notify } from '@/lib/contacts'
import { createServiceClient } from '@/lib/supabase/server'

/**
 * What Claude costs, and what is left of the monthly credit.
 *
 * Anthropic does not tell an app how much credit is left: that needs an Admin
 * key, which an individual account cannot create. So every call is counted
 * here, at the prices of the account's plan page. Credit from a Claude plan
 * comes once per billing cycle and does not roll over
 * (platform.claude.com/docs, "API credits for subscribers", 26 December 2026).
 */

/** Dollars per million tokens: input, output, read from cache. Pricing page of 26 December 2026. */
const PRICES: Record<string, [number, number, number]> = {
  'claude-fable-5-2': [8, 40, 0.2], 'claude-fable-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1],
  'claude-opus-5-6': [4, 20, 0.2], 'claude-opus-5-5': [4, 20, 0.2], 'claude-opus-5': [5, 25, 0.5],
  'claude-opus-4-8': [5, 25, 0.5], 'claude-opus-4-7': [5, 25, 0.5], 'claude-opus-4-6': [5, 25, 0.5],
  'claude-sonnet-5-6': [2, 10, 0.1], 'claude-sonnet-5-5': [2, 10, 0.1], 'claude-sonnet-5': [2, 10, 0.2], 'claude-sonnet-4-6': [3, 15, 0.3],
  'claude-haiku-5-5': [0.1, 0.5, 0.01], 'claude-haiku-4-5': [1, 5, 0.1],
}
/** Writing to the 5-minute cache, the only kind this app uses. */
const CACHE_WRITE = 1.25
/** Haiku 5.5 costs five times as much for a prompt above this. */
const HAIKU_LONG = 100_000

type Tokens = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }

/** Dollars for one call. Null: a model whose price is not in the list. */
export function priceOf(model: string, t: Tokens): number | null {
  const name = model.replace(/-\d{8}$/, '')
  const price = PRICES[name]
  if (!price) return null
  const [input, output, read] = price
  const written = t.cache_creation_input_tokens ?? 0
  const cached = t.cache_read_input_tokens ?? 0
  const dollars = (t.input_tokens * input + written * input * CACHE_WRITE + cached * read + t.output_tokens * output) / 1_000_000
  return name === 'claude-haiku-5-5' && t.input_tokens + written + cached > HAIKU_LONG ? dollars * 5 : dollars
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** The billing cycle that `now` falls in. Day 31 means the last day of a shorter month. */
export function cycleOf(day: number, now = new Date()): { from: string; renews: string } {
  const start = (month: number) => {
    const last = new Date(Date.UTC(now.getUTCFullYear(), month + 1, 0)).getUTCDate()
    return new Date(Date.UTC(now.getUTCFullYear(), month, Math.min(day, last)))
  }
  const month = now.getUTCMonth()
  return start(month) <= now
    ? { from: isoDay(start(month)), renews: isoDay(start(month + 1)) }
    : { from: isoDay(start(month - 1)), renews: isoDay(start(month)) }
}

/** An alert when a fifth is left. */
export const LOW_SHARE = 0.2
/** 0 fine, 1 little left, 2 used up. */
export const spendLevel = (left: number, credit: number) => (left <= 0 ? 2 : left < credit * LOW_SHARE ? 1 : 0)

export type AiCredit = {
  credit: number; day: number; spent: number; left: number; calls: number
  /** Calls to a model without a known price: they are missing from `spent`. */
  unpriced: number
  from: string; renews: string
  /** Claude itself refused a call for lack of credit, whatever was counted here. */
  refused: boolean
}

/** For the AI Chatbot page. Null while the table is not there yet. */
export async function readCredit(db: any, userId: string): Promise<AiCredit | null> {
  const config = await getB2bConfig(db, userId)
  const { from, renews } = cycleOf(config.ai_credit_day)
  const { data, error } = await db.from('ai_spend').select('cost, calls, unpriced').eq('user_id', userId).gte('day', from)
  if (error) return null
  const sum = (key: string) => (data ?? []).reduce((total: number, row: any) => total + Number(row[key]), 0)
  const credit = Number(config.ai_credit)
  const spent = sum('cost')
  const left = credit - spent
  return {
    credit, day: config.ai_credit_day, spent, left, calls: sum('calls'), unpriced: sum('unpriced'), from, renews,
    refused: config.ai_credit_cycle === from && config.ai_credit_level === 2 && left > 0,
  }
}

/** Counts one call. A failure here is logged and never costs the answer. */
export async function recordSpend(userId: string, model: string, tokens: Tokens): Promise<void> {
  try {
    const db = createServiceClient()
    const config = await getB2bConfig(db, userId)
    const { from, renews } = cycleOf(config.ai_credit_day)
    const cost = priceOf(model, tokens)
    if (cost === null) console.error('[spend] no price for', model)
    const { data: spent, error } = await db.rpc('add_ai_spend', {
      p_user: userId, p_day: isoDay(new Date()), p_model: model, p_cost: cost ?? 0, p_unpriced: cost === null ? 1 : 0, p_from: from,
      p_input: tokens.input_tokens, p_output: tokens.output_tokens,
      p_cache_write: tokens.cache_creation_input_tokens ?? 0, p_cache_read: tokens.cache_read_input_tokens ?? 0,
    })
    if (error) throw new Error(error.message)

    const credit = Number(config.ai_credit)
    const left = credit - Number(spent)
    const level = spendLevel(left, credit)
    const before = config.ai_credit_cycle === from ? config.ai_credit_level : 0
    // Claude answered, so "used up" from an earlier refusal is over.
    if (level < before) await db.from('b2b_config').update({ ai_credit_level: level }).eq('user_id', userId)
    else if (level > before) {
      await alertOnce(db, userId, from, level, level === 2
        ? `The $${credit} of Claude credit for this month is used up by this app's count. The next credit comes on ${longDay(renews)}.`
        : `Only $${left.toFixed(2)} of the $${credit} Claude credit is left. The next credit comes on ${longDay(renews)}.`)
    }
  } catch (e) {
    console.error('[spend] not counted', e instanceof Error ? e.message : e)
  }
}

/** Claude refused for lack of credit: that is certain, whatever was counted. */
export async function creditRefused(userId: string): Promise<void> {
  try {
    const db = createServiceClient()
    const { from, renews } = cycleOf((await getB2bConfig(db, userId)).ai_credit_day)
    await alertOnce(db, userId, from, 2, `Claude has no credit left, so the AI has stopped. Chats come to you until you add credit or the next one comes on ${longDay(renews)}.`)
  } catch (e) {
    console.error('[spend] refusal not noted', e instanceof Error ? e.message : e)
  }
}

export const longDay = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })

/** One alert per level and cycle, also when two calls cross the line together. */
async function alertOnce(db: any, userId: string, cycle: string, level: number, text: string) {
  await db.from('b2b_config').upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true })
  const { data } = await db.from('b2b_config').update({ ai_credit_level: level, ai_credit_cycle: cycle }).eq('user_id', userId)
    .or(`ai_credit_cycle.is.null,ai_credit_cycle.neq.${cycle},ai_credit_level.lt.${level}`).select('user_id')
  if (data?.length) await notify(db, userId, level === 2 ? 'error' : 'warning', text, '/chatbot')
}
