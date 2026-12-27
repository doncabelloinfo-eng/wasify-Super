import { findOrCreateConversation, isSuppressed, notify } from '@/lib/contacts'
import { matchesKeyword, normalize, recordOutbound, type InboundCtx } from '@/lib/engines/types'
import { sendTemplate, sendWhatsApp } from '@/lib/whatsapp/send'
import { canSendFreeText } from '@/lib/window'
import { getB2bConfig } from '@/lib/b2b/config'
import { stageDef, type StageKey } from '@/lib/b2b/facts'
import { nextFollowupSlot } from '@/lib/b2b/hours'
import { kitRule, offerOf, type Offer } from '@/lib/b2b/offer'
import { library, nodeTitle, templateNames, wordsOf } from './message'
import { CHAT_TRIGGERS, endsIt, exitsOf, isChat, isMessage, matches, mayMove, pickExit, stillLeads, waitLabel, waitMinutes, type Facts, type Flow, type FlowNode, type FlowStatus } from './model'
import { fillNamed, valuesFor } from './vars'

/**
 * Runs the workflows.
 *
 * A run is one lead (or one chat) on its way through one workflow, and stands
 * at one step. Something moves it on: the clock, an answer, or a message that
 * went out. Messages to a lead are not sent here: they become a b2b_job, which
 * is claimed before it leaves and so can never go twice.
 *
 * Where a run stands is saved before the step is done, with a date to try
 * again. After a crash the step is simply done once more, and every step can
 * bear that: moving, tagging and queueing twice change nothing. The one that
 * cannot is a text in a chat, so that one is marked before it leaves.
 */

type Row = Record<string, any>
type OwnedFlow = Flow & { user_id: string }
type Env = { db: any; flow: OwnedFlow; run: Row; lead: any | null; ctx?: InboundCtx }

const AGAIN_AFTER = 10 * 60_000
const MAX_CHAIN = 40
const MAX_STEPS = 300
const MAX_FAILS = 5
/** The lead no longer fits the way that led to this message. */
export const CHANGED = 'their details changed, so another step fits better'

const FLOW = 'id, user_id, name, status, trigger_type, trigger_config, flow_nodes (node_key, node_type, position, config)'
const inAWhile = () => new Date(Date.now() + AGAIN_AFTER).toISOString()

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

export function toFlow(row: any): OwnedFlow {
  const nodes = [...(row.flow_nodes ?? [])].sort((a: any, b: any) => a.position - b.position).map((n: any): FlowNode => {
    const config = n.config ?? {}
    // Saved by the first version of the builder.
    if (n.node_type === 'delay') return { key: n.node_key, type: 'wait', config: { ...config, until: 'time', amount: Number(config.delay_minutes) || 0, unit: 'minutes' } }
    if (['list', 'condition', 'webhook'].includes(n.node_type)) return { key: n.node_key, type: 'end', config: {} }
    return { key: n.node_key, type: n.node_type, config }
  })
  return { id: row.id, user_id: row.user_id, name: row.name, status: row.status, trigger_type: row.trigger_type, trigger_config: row.trigger_config ?? {}, nodes }
}

/** `userId`: whose it must be. Needed wherever the database itself does not check that. */
export async function loadFlow(db: any, id: string | null | undefined, userId?: string): Promise<OwnedFlow | null> {
  if (!id) return null
  let query = db.from('flows').select(FLOW).eq('id', id)
  if (userId) query = query.eq('user_id', userId)
  const { data, error } = await query.maybeSingle()
  if (error) throw new Error(`workflow: ${error.message}`)
  return data ? toFlow(data) : null
}

/** Everything that is not a draft, oldest first. */
export async function runningFlows(db: any, userId: string): Promise<OwnedFlow[]> {
  const { data, error } = await db.from('flows').select(FLOW).eq('user_id', userId).in('status', ['review', 'active']).order('created_at')
  if (error) throw new Error(`workflows: ${error.message}`)
  return (data ?? []).map(toFlow)
}

export async function factsOf(db: any, lead: any | null, contactId: string, offer: Offer): Promise<Facts> {
  const [{ data: conv }, { data: tags }] = await Promise.all([
    db.from('conversations').select('last_inbound_at, email_last_inbound_at').eq('contact_id', contactId).limit(1).maybeSingle(),
    db.from('contact_tags').select('tag_id').eq('contact_id', contactId),
  ])
  return {
    segment: lead?.segment ?? null, kit: kitRule(offer, lead?.segment), stage: lead?.stage ?? null,
    replied: [conv?.last_inbound_at, conv?.email_last_inbound_at].some((at) => at && (!lead || at > lead.created_at)),
    account: lead?.account_active_at ? 'open' : lead?.shopify_company_id ? 'requested' : 'none',
    zone: lead?.zone_status ?? 'unknown', source: lead?.source ?? 'whatsapp', tracking: !!lead?.tracking_url,
    tags: (tags ?? []).map((t: any) => t.tag_id),
  }
}

const factsFor = async (env: Env) => factsOf(env.db, env.lead, env.run.contact_id, offerOf(await getB2bConfig(env.db, env.flow.user_id)))

async function leadRuns(db: any, leadId: string): Promise<Row[]> {
  const { data, error } = await db.from('flow_runs').select('*').eq('lead_id', leadId).eq('status', 'active')
  if (error) throw new Error(`workflow runs: ${error.message}`)
  return data ?? []
}

/* ------------------------------------------------------------------ */
/* Writing                                                             */
/* ------------------------------------------------------------------ */

/** False when the run was stopped by somebody else in the meantime. */
async function save(env: Env, patch: Row): Promise<boolean> {
  const { data, error } = await env.db.from('flow_runs').update(patch).eq('id', env.run.id).eq('status', 'active').select('id')
  if (error) throw new Error(`workflow run: ${error.message}`)
  if (!data?.length) return false
  Object.assign(env.run, patch)
  return true
}

/** ok | waiting | skipped | branch | error | done | stopped | failed */
async function log(env: { db: any; flow: { id: string; user_id: string }; run: Row }, node: FlowNode | null, status: string, detail?: string) {
  await env.db.from('flow_events').insert({
    user_id: env.flow.user_id, flow_id: env.flow.id, run_id: env.run.id, contact_id: env.run.contact_id,
    node_key: node?.key ?? null, status, detail: detail?.slice(0, 500) ?? null,
  })
}

async function count(db: any, flowId: string, column: 'entered_count' | 'completed_count') {
  const { data } = await db.from('flows').select(column).eq('id', flowId).maybeSingle()
  if (data) await db.from('flows').update({ [column]: (data[column] ?? 0) + 1 }).eq('id', flowId)
}

async function finish(env: Env, status: 'completed' | 'stopped' | 'failed', reason?: string) {
  const ended = await save(env, { status, ended_at: new Date().toISOString(), resume_after: null, context: { ...env.run.context, ...(reason ? { reason } : {}) } })
  if (!ended) return
  if (status === 'completed') await count(env.db, env.flow.id, 'completed_count')
  await log(env, null, status === 'completed' ? 'done' : status, reason)
}

/** End a run from outside, and take back the message it was about to send. */
export async function stopRun(db: any, run: Row, reason: string) {
  await db.from('flow_runs').update({ status: 'stopped', ended_at: new Date().toISOString(), resume_after: null, context: { ...run.context, reason } }).eq('id', run.id).eq('status', 'active')
  await db.from('b2b_jobs').update({ status: 'cancelled', last_error: reason }).in('status', ['held', 'pending']).eq('payload->>run_id', run.id)
  await log({ db, flow: { id: run.flow_id, user_id: run.user_id }, run }, null, 'stopped', reason)
}

/** Nothing more for this lead: closed, erased, or they asked us to stop. */
export async function stopLead(db: any, leadId: string, reason: string, except?: string) {
  for (const run of await leadRuns(db, leadId)) if (run.id !== except) await stopRun(db, run, reason)
  await db.from('b2b_jobs').update({ status: 'cancelled', last_error: reason })
    .eq('lead_id', leadId).in('status', ['held', 'pending']).not('kind', 'like', 'CAPI:%').not('kind', 'like', 'SHOPIFY%')
}

/** The round one event started, for example an order that was cancelled. */
export async function stopEntry(db: any, leadId: string, entry: string, reason: string) {
  for (const run of await leadRuns(db, leadId)) if (run.context?.entry === entry) await stopRun(db, run, reason)
}

/** Draft, Ask me first or Live. Returns how many leads and chats were taken out of it. */
export async function switchFlow(db: any, flow: OwnedFlow, to: FlowStatus): Promise<number> {
  const { error } = await db.from('flows').update({ status: to }).eq('id', flow.id)
  if (error) throw new Error(error.message)
  if (to === 'review') {
    // What was about to go out by itself now waits for a yes.
    await db.from('b2b_jobs').update({ status: 'held' }).eq('status', 'pending').eq('payload->>flow_id', flow.id)
  }
  if (to !== 'draft') return 0
  const { data: runs } = await db.from('flow_runs').select('*').eq('flow_id', flow.id).eq('status', 'active')
  for (const run of runs ?? []) await stopRun(db, run, 'the workflow was switched off')
  return runs?.length ?? 0
}

/* ------------------------------------------------------------------ */
/* News about a lead                                                   */
/* ------------------------------------------------------------------ */

export type News = { type: 'lead_created' } | { type: 'stage'; stage: StageKey } | { type: 'account_open' } | { type: 'order_paid'; id: string }

/**
 * Tell the workflows what happened: some end, some change their way, some
 * start. Returns how many started.
 *
 * `silent`: a person chose not to write now, so nothing starts.
 * `run`: the workflow that caused this itself; it goes on.
 */
export async function leadNews(db: any, lead: any, news: News, opts: { silent?: boolean; run?: string } = {}): Promise<number> {
  if (lead.is_test || !lead.contact_id) return 0
  const flows = (await runningFlows(db, lead.user_id)).filter((f) => !isChat(f.trigger_type))
  const runs = (await leadRuns(db, lead.id)).filter((r) => r.id !== opts.run)
  if (!flows.length && !runs.length) return 0

  const ended = { stage: news.type === 'stage' ? news.stage : undefined, account_open: news.type === 'account_open' }
  for (const run of runs) {
    const flow = flows.find((f) => f.id === run.flow_id)
    if (flow && !endsIt(flow.trigger_config.exits, ended)) await lookAgain(db, run, flow, lead)
    else await stopRun(db, run, !flow ? 'the workflow was switched off' : news.type === 'stage' ? `moved to ${stageDef(news.stage).name}` : 'their account is open')
  }
  if (opts.silent) return 0

  let started = 0
  const facts = await factsOf(db, lead, lead.contact_id, offerOf(await getB2bConfig(db, lead.user_id)))
  for (const flow of flows) {
    if (flow.trigger_type !== news.type || (news.type === 'stage' && flow.trigger_config.stage !== news.stage)) continue
    if (!matches(flow.trigger_config.rules, facts)) continue
    if (await start(db, flow, lead, news.type === 'order_paid' ? news.id : '')) started++
  }
  return started
}

/** Their type of business or their area was corrected: a waiting message may no longer be the right one. */
export async function leadCorrected(db: any, lead: any) {
  for (const run of await leadRuns(db, lead.id)) {
    const flow = await loadFlow(db, run.flow_id, run.user_id)
    if (flow) await lookAgain(db, run, flow, lead)
  }
}

async function start(db: any, flow: OwnedFlow, lead: any, entry: string): Promise<boolean> {
  if (!flow.nodes.length) return false
  if (flow.trigger_config.restart) {
    for (const old of await leadRuns(db, lead.id)) if (old.flow_id === flow.id && old.context?.entry !== entry) await stopRun(db, old, 'it started again')
  }
  const { data: run, error } = await db.from('flow_runs').insert({
    user_id: flow.user_id, flow_id: flow.id, contact_id: lead.contact_id, lead_id: lead.id, status: 'active',
    run_key: [flow.id, lead.id, entry].filter(Boolean).join(':'), current_node: flow.nodes[0].key, resume_after: inAWhile(), context: entry ? { entry } : {},
  }).select('*').single()
  // They went through it already: once per lead, or once per order.
  if (error?.code === '23505') return false
  if (error) throw new Error(`workflow start: ${error.message}`)
  await count(db, flow.id, 'entered_count')
  await walk({ db, flow, run, lead }, run.current_node)
  return true
}

/** A run that waits to send: is this still the message that fits? If not, take the way that does. */
async function lookAgain(db: any, run: Row, flow: OwnedFlow, lead: any) {
  const node = flow.nodes.find((n) => n.key === run.current_node)
  const asked: string | null = run.context?.asked ?? null
  if (!node || !asked || !isMessage(node.type)) return
  const env: Env = { db, flow, run, lead }
  if (stillLeads(flow.nodes, asked, node.key, await factsFor(env))) return
  const { data: taken } = await db.from('b2b_jobs').update({ status: 'cancelled', last_error: CHANGED })
    .in('status', ['held', 'pending']).eq('payload->>run_id', run.id).eq('payload->>node', node.key).select('id')
  // Already on its way: too late to change.
  if (taken?.length) await walk(env, asked)
}

/** They wrote to us. Reminders end here, and whoever waited for an answer goes on. */
export async function contactReplied(db: any, lead: any) {
  for (const run of await leadRuns(db, lead.id)) {
    const flow = await loadFlow(db, run.flow_id, run.user_id)
    const node = flow?.nodes.find((n) => n.key === run.current_node)
    if (!flow || !node) continue
    if (endsIt(flow.trigger_config.exits, { reply: true })) await stopRun(db, run, 'they wrote to us')
    else if (node.type === 'wait' && node.config.until === 'reply') await goOn({ db, flow, run, lead }, node, 'reply', 'They answered')
    else if (node.config.nudge) await stopRun(db, run, 'they replied')
    else await lookAgain(db, run, flow, lead)
  }
}

/** A person writes in this chat now, so reminders that wait to go out are dropped. */
export async function dropReminders(db: any, leadId: string, reason: string) {
  for (const run of await leadRuns(db, leadId)) {
    const flow = await loadFlow(db, run.flow_id, run.user_id)
    if (flow?.nodes.find((n) => n.key === run.current_node)?.config.nudge) await stopRun(db, run, reason)
  }
}

/* ------------------------------------------------------------------ */
/* Going through the steps                                             */
/* ------------------------------------------------------------------ */

/** Move a run on from this step. Null when it no longer stands there: somebody else was first. */
async function leave(db: any, run: Row, from: string, to: string | undefined, statuses: string[]): Promise<Row | null> {
  const { data, error } = await db.from('flow_runs')
    .update({ status: 'active', ended_at: null, current_node: to ?? from, resume_after: inAWhile(), context: { ...run.context, asked: null } })
    .eq('id', run.id).eq('current_node', from).in('status', statuses).select('*')
  if (error) throw new Error(`workflow run: ${error.message}`)
  return data?.[0] ?? null
}

/** Leave a step where the run was waiting, by one of its ways out. */
async function goOn(env: Env, node: FlowNode, exit: string, detail?: string): Promise<boolean> {
  const way = exitsOf(node).find((e) => e.id === exit)
  // Only one of the clock, an answer or a second webhook may take it from here,
  // so the same update that takes it also moves it on.
  if (!(await leave(env.db, env.run, node.key, way?.next, ['active']))) return false
  await log(env, node, exit === 'next' ? 'ok' : 'branch', detail)
  if (way?.next) return walk(env, way.next)
  await finish(env, 'completed')
  return false
}

/** Returns true when it said something in the chat. */
async function walk(env: Env, from: string): Promise<boolean> {
  try {
    return await steps(env, from)
  } catch (e: any) {
    const reason = String(e?.message ?? e)
    console.error('[workflows]', env.flow.name, reason)
    const fails = Number(env.run.context?.fails ?? 0) + 1
    if (fails >= MAX_FAILS) {
      await finish(env, 'failed', reason)
      await notify(env.db, env.flow.user_id, 'error', `The workflow “${env.flow.name}” stopped for ${env.lead?.business_name || 'a contact'}: ${reason}`, env.lead ? `/leads?id=${env.lead.id}` : '/flows')
    } else {
      await save(env, { context: { ...env.run.context, fails }, resume_after: inAWhile() })
      await log(env, null, 'error', reason)
    }
    return false
  }
}

async function steps(env: Env, from: string): Promise<boolean> {
  const { db, flow, run } = env
  const userId = flow.user_id
  let key: string | undefined = from
  let spoke = false
  // The If / else that has just sent them this way, so it can be asked again later.
  let asked: string | null = from === run.current_node ? run.context?.asked ?? null : null
  const halfSent: string | null = run.context?.sending ?? null

  for (let i = 0; i < MAX_CHAIN && key; i++) {
    const node: FlowNode | undefined = flow.nodes.find((n) => n.key === key)
    if (!node) {
      await finish(env, 'stopped', 'this step is no longer in the workflow')
      return spoke
    }
    if (i === 0 && halfSent === node.key) {
      // It may have arrived. Better one message too few than the same one twice.
      await finish(env, 'failed', 'it was interrupted while sending')
      const conversationId = await findOrCreateConversation(db, userId, run.contact_id)
      await notify(db, userId, 'error', `The workflow “${flow.name}” was interrupted while it sent “${nodeTitle(node)}”. Check the chat before you write to them.`, `/inbox?c=${conversationId}`)
      return spoke
    }
    const c = node.config
    const done = Number(run.context?.steps ?? 0) + 1
    if (done > MAX_STEPS) {
      await finish(env, 'failed', 'it went round in circles')
      return spoke
    }
    if (!(await save(env, { current_node: node.key, resume_after: inAWhile(), context: { ...run.context, steps: done, asked, sending: null } }))) return spoke

    switch (node.type) {
      case 'template':
      case 'message':
      case 'email':
      case 'buttons': {
        if (env.lead && run.lead_id) {
          const state = await queue(env, node)
          if (state === 'waiting') {
            await log(env, node, 'waiting', flow.status === 'review' ? 'Waits for you to press Send now' : undefined)
            // Not if the message has already gone and moved the run on.
            await db.from('flow_runs').update({ resume_after: null }).eq('id', run.id).eq('current_node', node.key).eq('status', 'active')
            return spoke
          }
          await log(env, node, 'skipped', 'They already got this message')
          break
        }
        const said = await say(env, node)
        if ('later' in said) {
          await save(env, { resume_after: said.later.toISOString() })
          return spoke
        }
        if ('error' in said) {
          await log(env, node, 'error', said.error)
          if (!c.optional || said.stop) {
            await finish(env, said.stop ? 'stopped' : 'failed', said.error)
            return spoke
          }
          break
        }
        spoke = true
        await log(env, node, 'ok')
        if (node.type === 'buttons') {
          await save(env, { resume_after: null, context: { ...run.context, sending: null } })
          return spoke
        }
        break
      }
      case 'wait': {
        const until = new Date(Date.now() + waitMinutes(c) * 60_000)
        await save(env, { resume_after: until.toISOString(), context: { ...run.context, waited: true } })
        await log(env, node, 'waiting', c.until === 'reply' ? `For an answer, ${waitLabel(c)} at most` : waitLabel(c))
        return spoke
      }
      case 'if': {
        const exit = pickExit(node, await factsFor(env))
        await log(env, node, 'branch', exit.label)
        key = exit.next
        asked = node.key
        continue
      }
      case 'stage': {
        const { moveLead } = await import('@/lib/b2b/stages')
        if (!env.lead) {
          const { ensureLeadForContact } = await import('@/lib/b2b/leads')
          env.lead = await ensureLeadForContact(db, userId, { id: run.contact_id })
        }
        const go = !!c.stage && mayMove(env.lead.stage, c.stage)
        if (go) await moveLead(db, userId, env.lead, c.stage!, { run: run.id })
        await log(env, node, go ? 'ok' : 'skipped', go ? `Moved to ${stageDef(c.stage!).name}` : `Already at ${stageDef(env.lead.stage).name}`)
        if (env.lead.closed_at) {
          await finish(env, 'completed')
          return spoke
        }
        break
      }
      case 'tag':
        await tag(db, userId, run.contact_id, c)
        await log(env, node, 'ok')
        break
      case 'assign':
      case 'ai': {
        const conversationId = await findOrCreateConversation(db, userId, run.contact_id)
        const patch: Row = node.type === 'ai' ? { ai_paused: !c.on } : { assigned_to: c.agent_id || (await ownAgent(db, userId)) }
        await db.from('conversations').update(patch).eq('id', conversationId).eq('user_id', userId)
        await log(env, node, 'ok')
        break
      }
      case 'notify': {
        const { data: contact } = await db.from('contacts').select('name').eq('id', run.contact_id).maybeSingle()
        const text = fillNamed(c.text ?? '', valuesFor(env.lead, contact?.name, offerOf(await getB2bConfig(db, userId))))
        const conversationId = env.lead ? null : await findOrCreateConversation(db, userId, run.contact_id)
        await notify(db, userId, 'info', `${env.lead?.business_name || contact?.name || 'A contact'}: ${text}`, env.lead ? `/leads?id=${env.lead.id}` : `/inbox?c=${conversationId}`)
        await log(env, node, 'ok')
        break
      }
      case 'goto':
        key = c.next
        continue
      case 'end':
        key = undefined
        continue
    }
    key = c.next
    asked = null
  }
  // Out of breath, not finished: the clock takes it from here.
  if (key) await save(env, { current_node: key, resume_after: new Date().toISOString() })
  else await finish(env, 'completed')
  return spoke
}

async function ownAgent(db: any, userId: string): Promise<string | null> {
  const { data } = await db.from('agents').select('id').eq('user_id', userId).eq('is_self', true).limit(1).maybeSingle()
  return data?.id ?? null
}

async function tag(db: any, userId: string, contactId: string, c: FlowNode['config']) {
  const { data: known } = c.tag_id ? await db.from('tags').select('id').eq('id', c.tag_id).eq('user_id', userId).maybeSingle() : { data: null }
  if (!known && c.remove) return
  if (!known && !c.tag_name) throw new Error('the tag no longer exists')
  if (c.remove) await db.from('contact_tags').delete().eq('contact_id', contactId).eq('tag_id', known.id)
  else if (known) await db.from('contact_tags').upsert({ user_id: userId, contact_id: contactId, tag_id: known.id }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true })
  else {
    const { addTag } = await import('@/lib/b2b/leads')
    await addTag(db, userId, contactId, c.tag_name!)
  }
}

/* ------------------------------------------------------------------ */
/* Messages to a lead: through the queue                               */
/* ------------------------------------------------------------------ */

/** One row per message and lead, so the same message never goes twice, whichever workflow asks. */
async function queue(env: Env, node: FlowNode): Promise<'waiting' | 'had it'> {
  const { db, flow, run, lead } = env
  const { data: contact } = await db.from('contacts').select('phone, email').eq('id', run.contact_id).maybeSingle()
  const { canEmailLead } = await import('@/lib/b2b/jobs')
  const byEmail = node.type === 'email' || (!contact?.phone && (await canEmailLead(db, lead, contact?.email)))
  const entry = run.context?.entry
  const kind = `${byEmail ? 'E:' : ''}${node.config.key || `F-${node.key}`}${entry ? `:${entry}` : ''}`
  const fresh = { status: flow.status === 'active' ? 'pending' : 'held', run_after: new Date().toISOString(), payload: { flow_id: flow.id, run_id: run.id, node: node.key, title: nodeTitle(node), asked: run.context?.asked ?? null } }

  const { error } = await db.from('b2b_jobs').insert({ user_id: flow.user_id, lead_id: lead.id, kind, ...fresh })
  if (!error) return 'waiting'
  if (error.code !== '23505') throw new Error(`message ${kind}: ${error.message}`)

  const { data: old } = await db.from('b2b_jobs').select('id, status, last_error, payload').eq('lead_id', lead.id).eq('kind', kind).maybeSingle()
  if (old?.payload?.run_id !== run.id) return 'had it'
  if (['held', 'pending', 'running'].includes(old.status)) return 'waiting'
  // It was taken back because another way fitted better, and now this one does again.
  if (old.status === 'cancelled' && old.last_error === CHANGED) {
    const { data: back } = await db.from('b2b_jobs').update({ ...fresh, last_error: null, attempts: 0 }).eq('id', old.id).eq('status', 'cancelled').select('id')
    if (back?.length) return 'waiting'
  }
  return 'had it'
}

/** Is this message still the one its workflow would send now? */
export async function stillFits(db: any, flow: OwnedFlow, node: FlowNode, asked: string | null | undefined, lead: any): Promise<boolean> {
  if (!asked) return true
  const facts = await factsOf(db, lead, lead.contact_id, offerOf(await getB2bConfig(db, lead.user_id)))
  return stillLeads(flow.nodes, asked, node.key, facts)
}

/**
 * A queued message went out, or never will. Take its run to the next step.
 *
 * stop: nobody may write to this person now, so the whole workflow ends.
 * cannot: it failed. cancelled: a person took it back. Both end the workflow
 * too, unless the step says it can do without.
 */
export async function messageDone(db: any, job: any, res: Outcome) {
  try {
    if (job.payload?.run_id) await moveOn(db, job, res)
  } catch (e: any) {
    // The message itself is settled. The run is picked up at one of the next ticks.
    console.error('[workflows] could not move on after a message', e?.message ?? e)
  }
}

type Outcome = { sent: true } | { sent: false; reason: string; why: 'stop' | 'cannot' | 'cancelled' }

async function moveOn(db: any, job: any, res: Outcome): Promise<void> {
  const p = job.payload
  const { data: found, error } = await db.from('flow_runs').select('*').eq('id', p.run_id).eq('user_id', job.user_id).maybeSingle()
  if (error) throw new Error(error.message)
  // A message that failed and is sent by hand later picks its run up again.
  const from = res.sent ? ['active', 'failed'] : ['active']
  if (!found || found.current_node !== p.node || !from.includes(found.status)) return
  const [flow, { data: lead }] = await Promise.all([loadFlow(db, found.flow_id, found.user_id), db.from('b2b_leads').select('*').eq('id', job.lead_id).maybeSingle()])
  const node = flow?.nodes.find((n) => n.key === p.node)
  const again = !res.sent && res.reason === CHANGED && !!flow?.nodes.some((n) => n.key === p.asked)
  const goesOn = res.sent || res.reason === CHANGED || (res.why !== 'stop' && !!node?.config.optional)
  const next = again ? p.asked : goesOn ? node?.config.next : undefined
  // Told twice at the same moment: only one of the two takes it.
  const run = await leave(db, found, p.node, next, from)
  if (!run) return
  const env = { db, flow: flow ?? { id: run.flow_id, user_id: run.user_id }, run, lead } as Env
  if (!flow || !node || !lead) return finish(env, 'stopped', 'this step is no longer in the workflow')

  if (again) return void (await walk(env, p.asked))
  if (res.sent) await log(env, node, 'ok')
  else if (res.reason !== CHANGED) {
    await log(env, node, res.why === 'cannot' && !node.config.optional ? 'error' : 'skipped', res.reason)
    if (!goesOn) return finish(env, res.why === 'cannot' ? 'failed' : 'stopped', res.reason)
  }
  if (next) await walk(env, next)
  else await finish(env, 'completed')
}

/** May this message still go out for its run? The reason when it may not. */
export async function runIsOver(db: any, runId: string | undefined, userId: string): Promise<string | null> {
  if (!runId) return null
  const { data: run, error } = await db.from('flow_runs').select('status, context').eq('id', runId).eq('user_id', userId).maybeSingle()
  if (error) throw new Error(`workflow run: ${error.message}`)
  // Failed: a person sends it after all. Completed: the email copy of a last
  // message, or one the workflow could do without.
  if (run && ['active', 'failed', 'completed'].includes(run.status)) return null
  return run?.context?.reason || 'their workflow has ended'
}

/**
 * A message is out, or was taken back, and its run was never told: the server
 * went down in between. Without this the lead would stand there for ever.
 */
export async function catchUp(db: any): Promise<number> {
  const { data: runs, error } = await db.from('flow_runs')
    .select('id, current_node, b2b_leads!inner (b2b_jobs (id, user_id, lead_id, kind, status, last_error, payload, updated_at))')
    .eq('status', 'active').is('resume_after', null).order('started_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  let moved = 0
  for (const run of runs ?? []) {
    const jobs = (run.b2b_leads?.b2b_jobs ?? []).filter((j: any) => j.payload?.run_id === run.id && j.payload.node === run.current_node)
    if (jobs.some((j: any) => ['held', 'pending', 'running'].includes(j.status))) continue
    const last = jobs.sort((a: any, b: any) => (a.updated_at < b.updated_at ? 1 : -1))[0]
    // It may be on its way there right now.
    if (last && Date.now() - new Date(last.updated_at).getTime() < 5 * 60_000) continue
    if (!last) await db.from('flow_runs').update({ resume_after: new Date().toISOString() }).eq('id', run.id).eq('status', 'active').is('resume_after', null)
    else await messageDone(db, last, last.status === 'done' ? { sent: true } : { sent: false, reason: last.last_error || 'it was not sent', why: last.status === 'failed' ? 'cannot' : 'cancelled' })
    moved++
  }
  return moved
}

/* ------------------------------------------------------------------ */
/* The clock                                                           */
/* ------------------------------------------------------------------ */

export async function resumeDueFlowRuns(db: any): Promise<number> {
  const { data: due, error } = await db.from('flow_runs').select('*').eq('status', 'active')
    .not('resume_after', 'is', null).lte('resume_after', new Date().toISOString()).order('resume_after').limit(60)
  if (error) throw new Error(error.message)

  let resumed = 0
  for (const run of due ?? []) {
    const { data: mine } = await db.from('flow_runs').update({ resume_after: inAWhile() })
      .eq('id', run.id).eq('status', 'active').eq('resume_after', run.resume_after).select('id')
    if (!mine?.length) continue
    const flow = await loadFlow(db, run.flow_id, run.user_id)
    if (!flow || flow.status === 'draft') {
      await stopRun(db, run, 'the workflow was switched off')
      continue
    }
    const { data: lead } = run.lead_id ? await db.from('b2b_leads').select('*').eq('id', run.lead_id).maybeSingle() : { data: null }
    const env: Env = { db, flow, run, lead: lead ?? (await chatLead(db, flow.user_id, run)) }
    const node = flow.nodes.find((n) => n.key === run.current_node)
    if (node?.type === 'wait') await goOn(env, node, 'next', node.config.until === 'reply' ? 'No answer' : undefined)
    else await walk(env, run.current_node)
    resumed++
  }
  return resumed
}

async function chatLead(db: any, userId: string, run: Row) {
  const { leadForContact } = await import('@/lib/b2b/leads')
  return leadForContact(db, userId, run.contact_id)
}

/* ------------------------------------------------------------------ */
/* Chats: workflows somebody starts by writing                         */
/* ------------------------------------------------------------------ */

/**
 * Returns TRUE when a workflow answered this message. The webhook then leaves
 * the automations and the chatbot out, so nobody gets two answers to one.
 */
export async function runFlowForInbound(ctx: InboundCtx): Promise<boolean> {
  const { db, userId, contactId } = ctx
  const { data: run } = await db.from('flow_runs').select('*').eq('user_id', userId).eq('contact_id', contactId)
    .eq('status', 'active').is('lead_id', null).limit(1).maybeSingle()
  let unanswered: Row | null = null

  if (run) {
    const flow = await loadFlow(db, run.flow_id, run.user_id)
    const node = flow?.nodes.find((n) => n.key === run.current_node)
    if (!flow || !node || flow.status !== 'active') await stopRun(db, run, 'the workflow was switched off')
    else {
      const env: Env = { db, flow, run, ctx, lead: await chatLead(db, userId, run) }
      if (node.type === 'wait' && node.config.until === 'reply') return goOn(env, node, 'reply', 'They answered')
      if (node.type !== 'buttons') return false
      const tapped = node.config.buttons?.find((b) => b.id === ctx.interactiveReplyId) ?? node.config.buttons?.find((b) => normalize(b.title) === normalize(ctx.text))
      if (tapped) {
        await goOn(env, node, tapped.id, `Tapped “${tapped.title}”`)
        return true
      }
      if (node.config.next) return goOn(env, node, 'next', 'Wrote something else')
      // Nothing was planned for this: another workflow, a person or the AI may answer, and the buttons still work.
      await log(env, node, 'skipped', 'Wrote something instead of tapping a button')
      unanswered = run
    }
  }

  const { data: rows } = await db.from('flows').select(FLOW).eq('user_id', userId).eq('status', 'active').in('trigger_type', CHAT_TRIGGERS).order('created_at')
  for (const row of rows ?? []) {
    const flow = toFlow(row)
    if (!flow.nodes.length || !(await startsChat(flow, ctx))) continue
    // Not the same question twice in a row.
    if (unanswered?.flow_id === flow.id && Date.now() - new Date(unanswered!.started_at).getTime() < 24 * 3_600_000) continue
    const lead = await chatLead(db, userId, { contact_id: contactId })
    if (flow.trigger_config.rules?.length && !matches(flow.trigger_config.rules, await factsOf(db, lead, contactId, offerOf(await getB2bConfig(db, userId))))) continue
    // The question they never answered makes room for what they ask now.
    if (unanswered) await stopRun(db, unanswered, 'they asked for something else')
    const { data: fresh, error } = await db.from('flow_runs').insert({
      user_id: userId, flow_id: flow.id, contact_id: contactId, status: 'active', current_node: flow.nodes[0].key, resume_after: inAWhile(), context: {},
    }).select('*').single()
    // Two messages at once: the other one is already answering.
    if (error || !fresh) return false
    await count(db, flow.id, 'entered_count')
    return walk({ db, flow, run: fresh, lead, ctx }, fresh.current_node)
  }
  return false
}

async function startsChat(flow: Flow, ctx: InboundCtx): Promise<boolean> {
  const c = flow.trigger_config
  if (flow.trigger_type === 'keyword') {
    return (c.keywords ?? []).some((k) =>
      c.match === 'exact' ? normalize(ctx.text) === normalize(k)
        : c.match === 'starts_with' ? !!normalize(k) && normalize(ctx.text).startsWith(normalize(k))
        : matchesKeyword(ctx.text, k))
  }
  const { count: written } = await ctx.db.from('messages').select('id', { count: 'exact', head: true }).eq('contact_id', ctx.contactId).eq('sender_type', 'customer')
  return written === 1
}

/** Answer in the chat itself. Free text while the 24 hours last, a template after. */
async function say(env: Env, node: FlowNode): Promise<{ sent: true } | { later: Date } | { error: string; stop?: boolean }> {
  const { db, flow, run } = env
  const { data: contact } = await db.from('contacts').select('id, name, phone, opt_in_status, is_blocked').eq('id', run.contact_id).maybeSingle()
  if (!contact?.phone) return { error: 'the contact has no phone number', stop: true }
  if (contact.opt_in_status === 'opted_out' || contact.is_blocked || (await isSuppressed(db, flow.user_id, contact.phone))) return { error: 'this person asked not to be contacted', stop: true }
  // Answering somebody who writes is fine. Writing to them later by ourselves is not.
  if (env.lead?.closed_at && !env.ctx) return { error: 'lead closed', stop: true }
  if (run.context?.waited && !node.config.any_hour) {
    const slot = nextFollowupSlot(new Date())
    if (slot) return { later: slot }
  }
  const conversationId = await findOrCreateConversation(db, flow.user_id, contact.id)
  if (!conversationId) throw new Error('could not open the conversation')
  const { data: conv } = await db.from('conversations').select('last_inbound_at').eq('id', conversationId).maybeSingle()
  const { data: rows } = await db.from('message_templates').select('*').eq('user_id', flow.user_id).in('name', templateNames([{ nodes: [node] }]))
  const words = wordsOf(node, library(rows), valuesFor(env.lead, contact.name, offerOf(await getB2bConfig(db, flow.user_id))))
  if (!words?.text) return { error: 'the message is empty' }
  const open = canSendFreeText(conv?.last_inbound_at)
  if (!open && !words.template) return { error: 'the 24-hour window is closed, so only an approved message can be sent' }

  const buttons = node.type === 'buttons' ? (node.config.buttons ?? []).slice(0, 3).map((b) => ({ id: b.id, title: b.title })) : []
  if (!(await save(env, { context: { ...run.context, sending: node.key } }))) return { error: 'the workflow was stopped', stop: true }
  const sent = !open
    ? await sendTemplate(flow.user_id, contact.phone, words.template!.name, templateBody(words.template!.params), words.template!.language)
    : await sendWhatsApp(flow.user_id, contact.phone, buttons.length ? { kind: 'interactive-buttons', body: words.text, buttons } : { kind: 'text', body: words.text })
  if (!sent.ok) return { error: sent.error }
  await recordOutbound({ ...env.ctx, db, userId: flow.user_id, contactId: contact.id, conversationId, phone: contact.phone, text: '', interactiveReplyId: null }, {
    content: open ? words.text : words.template!.text, wamid: sent.wamid, contentType: !open ? 'template' : buttons.length ? 'interactive' : 'text',
    templateName: open ? undefined : words.template!.name, buttons,
  })
  return { sent: true }
}

export const templateBody = (params: string[]) => (params.length ? [{ type: 'body' as const, parameters: params.map((text) => ({ type: 'text' as const, text })) }] : undefined)

/** What this run is doing now, for the screens. */
export const whereItStands = (flow: Flow | undefined, run: Row): string => {
  const node = flow?.nodes.find((n) => n.key === run.current_node)
  return node ? nodeTitle(node) : ''
}
