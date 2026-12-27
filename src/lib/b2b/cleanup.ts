import { notify } from '@/lib/contacts'
import { mediaPath, MEDIA_BUCKET } from '@/lib/whatsapp/media-ref'
import { getB2bConfig } from './config'
import { saveSummaryToShopify } from './shopify'
import { SEGMENT_LABEL, stageDef, type Segment, type StageKey } from './facts'

/**
 * Cleanup of B2B chats and files, for a database with a 500 MB ceiling.
 *
 * Starts in 'report' mode: it counts what it WOULD delete and changes
 * nothing. Only the owner can switch it to 'delete', from a report they saw.
 *
 * Never touched, in any mode: open leads, chats active in the last 30 days,
 * the suppression list, consent proof, Meta lead IDs, contacts as such, and a
 * verified client that is not in Shopify yet.
 */

const DAY = 86_400_000
const ACTIVE_DAYS = 30
/** Leads handled per run. A backlog drains over the following nights. */
const PER_RUN = 100

export type CleanupReport = {
  at: string
  mode: 'report' | 'delete'
  days: number
  files: { count: number; bytes: number }
  junk_leads: { count: number; messages: number }
  old_messages: { clients: number; messages: number }
  waiting: { active_chat: number; not_in_shopify: number }
}

type Lead = {
  id: string; contact_id: string | null; stage: StageKey; closed_at: string | null; verified_at: string | null
  shopify_synced_at: string | null; shopify_customer_id: string | null; duplicate_of: string | null; [k: string]: any
}

export type Plan = { files: string[]; junk: Lead[]; clients: Lead[]; activeChat: number; notInShopify: number }

/** Which contacts each rule applies to. Pure: every "never" is decided here. */
export function planCleanup(
  leads: Lead[],
  lastActivity: Map<string, string | null>,
  opts: { now: number; days: number }
): Plan {
  const old = (iso: string | null, days: number) => !!iso && new Date(iso).getTime() < opts.now - days * DAY
  const plan: Plan = { files: [], junk: [], clients: [], activeChat: 0, notInShopify: 0 }

  const byContact = new Map<string, Lead[]>()
  for (const l of leads) if (l.contact_id) byContact.set(l.contact_id, [...(byContact.get(l.contact_id) ?? []), l])

  for (const [contactId, own] of byContact) {
    const main = own.filter((l) => !l.duplicate_of)
    // One open lead protects everything about that person.
    if (main.some((l) => !l.closed_at && !l.verified_at)) continue
    if (!main.length) continue

    const last = lastActivity.get(contactId) ?? null
    const active = !!last && !old(last, ACTIVE_DAYS)
    const client = main.find((l) => l.verified_at && !l.closed_at)
    const finished = client ? old(client.verified_at, opts.days) : main.every((l) => old(l.closed_at, opts.days))
    if (!finished) continue
    if (active) { plan.activeChat++; continue }

    if (!client) {
      plan.files.push(contactId)
      plan.junk.push(...own.filter((l) => !l.cleaned_at))
      continue
    }
    if (!client.shopify_synced_at) { plan.notInShopify++; continue }
    plan.files.push(contactId)
    plan.clients.push(client)
  }
  return plan
}

export async function runCleanup(db: any, userId: string, mode: 'report' | 'delete'): Promise<CleanupReport> {
  const { retention_days: days } = await getB2bConfig(db, userId)
  const now = Date.now()
  const cutoff = new Date(now - days * DAY).toISOString()

  const leads: Lead[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('b2b_leads').select('*').eq('user_id', userId).order('created_at').order('id').range(from, from + 999)
    if (error) throw new Error(`cleanup leads: ${error.message}`)
    leads.push(...(data ?? []))
    if ((data?.length ?? 0) < 1000) break
  }
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter(Boolean))] as string[]
  const lastActivity = new Map<string, string | null>()
  for (let i = 0; i < contactIds.length; i += 100) {
    const { data, error } = await db.from('conversations').select('contact_id, last_message_at, email_last_at').in('contact_id', contactIds.slice(i, i + 100))
    // Without this we would not know which chats are active: stop, do not guess.
    if (error) throw new Error(`cleanup chats: ${error.message}`)
    // Both are ISO dates from the same database, so the later one sorts last.
    for (const c of data ?? []) lastActivity.set(c.contact_id, [c.last_message_at, c.email_last_at].filter(Boolean).sort().pop() ?? null)
  }

  const plan = planCleanup(leads, lastActivity, { now, days })
  const report: CleanupReport = {
    at: new Date(now).toISOString(), mode, days,
    files: { count: 0, bytes: 0 },
    junk_leads: { count: 0, messages: 0 },
    old_messages: { clients: 0, messages: 0 },
    waiting: { active_chat: plan.activeChat, not_in_shopify: plan.notInShopify },
  }
  const budget = mode === 'delete' ? PER_RUN : Infinity

  for (const contactId of plan.files.slice(0, budget)) {
    const { data } = await db.from('messages').select('id, media_url, media_size').eq('user_id', userId).eq('contact_id', contactId).not('media_url', 'is', null).limit(1000)
    const stored = (data ?? []).filter((m: any) => mediaPath(m.media_url))
    if (!stored.length) continue
    if (mode === 'delete') {
      const { error } = await db.storage.from(MEDIA_BUCKET).remove(stored.map((m: any) => mediaPath(m.media_url)))
      if (error) throw new Error(`cleanup files: ${error.message}`)
      for (let i = 0; i < stored.length; i += 100) {
        await db.from('messages').update({ media_url: null }).in('id', stored.slice(i, i + 100).map((m: any) => m.id))
      }
    }
    report.files.count += stored.length
    report.files.bytes += stored.reduce((sum: number, m: any) => sum + (m.media_size ?? 0), 0)
  }

  const junkContacts = [...new Set(plan.junk.map((l) => l.contact_id as string))].slice(0, budget)
  for (const contactId of junkContacts) {
    const own = plan.junk.filter((l) => l.contact_id === contactId)
    report.junk_leads.count += own.length
    report.junk_leads.messages += await dropMessages(db, userId, contactId, null, mode)
    if (mode === 'delete') await forgetLead(db, userId, contactId, own)
  }

  for (const client of plan.clients.slice(0, budget)) {
    const waiting = await dropMessages(db, userId, client.contact_id!, cutoff, 'report')
    if (!waiting) continue
    if (mode === 'delete' && !(await keepSummary(db, client))) { report.waiting.not_in_shopify++; continue }
    report.old_messages.clients++
    report.old_messages.messages += mode === 'delete' ? await dropMessages(db, userId, client.contact_id!, cutoff, 'delete') : waiting
  }
  return report
}

async function dropMessages(db: any, userId: string, contactId: string, before: string | null, mode: 'report' | 'delete'): Promise<number> {
  let query = mode === 'delete'
    ? db.from('messages').delete({ count: 'exact' })
    : db.from('messages').select('id', { count: 'exact', head: true })
  query = query.eq('user_id', userId).eq('contact_id', contactId)
  if (before) query = query.lt('created_at', before)
  const { count, error } = await query
  if (error) throw new Error(`cleanup messages: ${error.message}`)
  return count ?? 0
}

/**
 * Forget who a junk lead was, keep that it happened. The phone stays on the
 * contact because the STOP list and the consent proof are read through it.
 */
export async function forgetLead(db: any, userId: string, contactId: string, own: Array<{ id: string; deal_id?: string | null }>) {
  const now = new Date().toISOString()
  await db.from('contacts')
    .update({ name: null, email: null, company: null, city: null, postcode: null, chat_summary: null, chat_summary_at: null })
    .eq('id', contactId).eq('user_id', userId)
  await db.from('conversations').update({ last_message_text: null, unread_count: 0, email_last_text: null, email_unread: 0, ai_summary: null, ai_summary_for: null, status: 'closed' }).eq('contact_id', contactId).eq('user_id', userId)
  await db.from('ai_replies').delete().eq('contact_id', contactId).eq('user_id', userId)
  await db.from('chatbot_handoffs').delete().eq('contact_id', contactId).eq('user_id', userId)
  const deals = own.map((l) => l.deal_id).filter(Boolean)
  if (deals.length) await db.from('deals').update({ title: 'Deleted lead' }).in('id', deals).eq('user_id', userId)
  const { error } = await db.from('b2b_leads')
    .update({
      raw_answers: [], business_name: null, link: null, provinces: null, sales_points: null, address: null, city: null, tax_id: null,
      verification_note: null, verification_media: [], kit_products: [], cleaned_at: now,
    })
    .in('id', own.map((l) => l.id)).eq('user_id', userId)
  if (error) throw new Error(`cleanup lead: ${error.message}`)
}

/** The summary must be on the contact AND in Shopify before a chat goes. */
async function keepSummary(db: any, client: Lead): Promise<boolean> {
  const { data: contact } = await db.from('contacts').select('id, chat_summary').eq('id', client.contact_id).maybeSingle()
  const summary = contact?.chat_summary?.trim() || fallbackSummary(client)
  if (!contact?.chat_summary) {
    const { error } = await db.from('contacts').update({ chat_summary: summary, chat_summary_at: new Date().toISOString() }).eq('id', client.contact_id)
    if (error) return false
  }
  return (await saveSummaryToShopify(client.user_id, client.shopify_customer_id, summary)).ok
}

function fallbackSummary(l: Lead): string {
  return [
    l.business_name, l.segment && SEGMENT_LABEL[l.segment as Segment], l.postal_code, `Stage: ${stageDef(l.stage).name}`,
    l.kit_products?.length && `Kit: ${l.kit_products.join(', ')}`,
  ].filter(Boolean).join(' · ')
}

/* ------------------------------------------------------------------ */
/* Storage alerts                                                      */
/* ------------------------------------------------------------------ */

/** Supabase free plan. */
const DB_LIMIT = 500 * 1024 * 1024
const FILE_LIMIT = 1024 * 1024 * 1024

export const storageLevel = (percent: number) => (percent >= 80 ? 80 : percent >= 60 ? 60 : 0)

export async function checkStorage(db: any, userId: string) {
  const { data, error } = await db.rpc('storage_usage')
  if (error) throw new Error(`storage: ${error.message}`)
  const dbPct = Math.round((data.db_bytes / DB_LIMIT) * 100)
  const filePct = Math.round((data.file_bytes / FILE_LIMIT) * 100)
  const level = storageLevel(Math.max(dbPct, filePct))
  const report = { at: new Date().toISOString(), db_bytes: data.db_bytes, db_pct: dbPct, file_bytes: data.file_bytes, file_pct: filePct }

  const { storage_level: before } = await getB2bConfig(db, userId)
  await db.from('b2b_config').upsert({ user_id: userId, storage_report: report, storage_level: level }, { onConflict: 'user_id' })
  // Once per level, not once per night.
  if (level > before) {
    await notify(db, userId, level >= 80 ? 'error' : 'warning', `Storage is above ${level}%: database ${dbPct}% of 500 MB, files ${filePct}% of 1 GB.`, '/leads?tab=setup')
  }
  return report
}
