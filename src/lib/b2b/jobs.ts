import { isSuppressed, notify, findOrCreateConversation } from '@/lib/contacts'
import { canSendFreeText } from '@/lib/window'
import { sendTemplate, sendWhatsApp } from '@/lib/whatsapp/send'
import { messageFor, messageVars, renderMessage, MESSAGES, type StageKey } from './facts'
import { getB2bConfig } from './config'
import { nextFollowupSlot } from './hours'
import { sendStageEvent } from './capi'
import { syncLeadCustomer } from './shopify'

/**
 * Work that belongs to a lead and happens later, or may need a second try.
 *
 * unique(lead_id, kind) means a kind is queued once in a lead's life, and a
 * row is claimed (pending → running) before anything leaves. So a message can
 * be lost in a crash, never sent twice — the right way round for WhatsApp.
 */

export const NUDGES = Object.entries(MESSAGES).filter(([, m]) => m.nudge).map(([k]) => k)
export const MESSAGE_KINDS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M8B', 'W1', 'W2']
const FIRST = ['M1', 'W1']
const MAX_ATTEMPTS = 6
const HOUR = 3_600_000

export async function enqueueJob(
  db: any,
  lead: any,
  kind: string,
  opts: { runAfter?: Date; held?: boolean } = {}
): Promise<string | null> {
  const { data, error } = await db
    .from('b2b_jobs')
    .upsert(
      {
        user_id: lead.user_id,
        lead_id: lead.id,
        kind,
        status: opts.held ? 'held' : 'pending',
        run_after: (opts.runAfter ?? new Date()).toISOString(),
      },
      { onConflict: 'lead_id,kind', ignoreDuplicates: true }
    )
    .select('id')
  if (error) throw new Error(`job ${kind}: ${error.message}`)
  return data?.[0]?.id ?? null
}

export async function cancelJobs(
  db: any,
  leadId: string,
  reason: string,
  only: { nudgesOnly?: boolean; messagesOnly?: boolean; kinds?: string[] } = {}
) {
  const kinds = only.kinds ?? (only.nudgesOnly ? NUDGES : only.messagesOnly ? MESSAGE_KINDS : null)
  let query = db
    .from('b2b_jobs')
    .update({ status: 'cancelled', last_error: reason })
    .eq('lead_id', leadId)
    .in('status', ['held', 'pending'])
  if (kinds) query = query.in('kind', kinds)
  await query
}

export type JobOutcome =
  | { result: 'done' }
  | { result: 'cancel'; reason: string }
  | { result: 'later'; at: Date }
  | { result: 'retry'; error: string }
  | { result: 'fail'; error: string }

/** Run everything due. Safe to call as often as you like. */
export async function runDueJobs(db: any, opts: { limit?: number; leadId?: string } = {}) {
  let query = db
    .from('b2b_jobs')
    .select('*')
    .eq('status', 'pending')
    .lte('run_after', new Date().toISOString())
    .order('run_after', { ascending: true })
    .limit(opts.limit ?? 40)
  if (opts.leadId) query = query.eq('lead_id', opts.leadId)
  const { data: jobs, error } = await query
  if (error) throw new Error(error.message)

  const summary: Record<string, number> = {}
  for (const job of jobs ?? []) {
    const outcome = await runJob(db, job)
    if (outcome) summary[outcome.result] = (summary[outcome.result] ?? 0) + 1
  }
  return summary
}

export async function runJob(db: any, job: any): Promise<JobOutcome | null> {
  // Claim it. A second runner finds no pending row and walks away.
  const { data: claimed } = await db
    .from('b2b_jobs')
    .update({ status: 'running', attempts: (job.attempts ?? 0) + 1 })
    .eq('id', job.id)
    .eq('status', 'pending')
    .select('id')
  if (!claimed?.length) return null

  const attempts = (job.attempts ?? 0) + 1
  let lead: any = null
  let outcome: JobOutcome
  try {
    const { data } = await db.from('b2b_leads').select('*').eq('id', job.lead_id).maybeSingle()
    lead = data
    outcome = lead ? await perform(db, lead, job.kind) : { result: 'cancel', reason: 'lead no longer exists' }
  } catch (e: any) {
    outcome = { result: 'retry', error: String(e?.message ?? e) }
  }

  if (outcome.result === 'retry' && attempts >= MAX_ATTEMPTS) outcome = { result: 'fail', error: outcome.error }

  const patch: Record<string, unknown> =
    outcome.result === 'done'
      ? { status: 'done', last_error: null }
      : outcome.result === 'cancel'
        ? { status: 'cancelled', last_error: outcome.reason }
        : outcome.result === 'later'
          ? { status: 'pending', run_after: outcome.at.toISOString(), attempts: job.attempts ?? 0 }
          : outcome.result === 'retry'
            ? {
                status: 'pending',
                last_error: outcome.error,
                run_after: new Date(Date.now() + HOUR * 0.25 * 2 ** (attempts - 1)).toISOString(),
              }
            : { status: 'failed', last_error: outcome.error }
  await db.from('b2b_jobs').update(patch).eq('id', job.id)

  if (outcome.result === 'done' && lead) await afterSent(db, lead, job.kind)

  // Say it at the first problem and again when we give up, not on every retry.
  const problem = outcome.result === 'retry' || outcome.result === 'fail' ? outcome.error : null
  if (problem && lead && (attempts === 1 || outcome.result === 'fail')) {
    await notify(
      db,
      lead.user_id,
      outcome.result === 'fail' ? 'error' : 'warning',
      `${label(job.kind)} for ${lead.business_name || 'a B2B lead'} ${outcome.result === 'fail' ? 'failed' : 'did not go out yet'}: ${problem}`,
      `/leads?id=${lead.id}`
    )
  }
  return outcome
}

const label = (kind: string) =>
  kind.startsWith('CAPI:') ? 'Meta lead-quality event' : kind === 'SHOPIFY_CUSTOMER' ? 'Shopify customer' : `Message ${kind}`

async function perform(db: any, lead: any, kind: string): Promise<JobOutcome> {
  if (kind.startsWith('CAPI:')) return sendStageEvent(db, lead, kind.slice(5) as StageKey)
  if (kind === 'SHOPIFY_CUSTOMER') return syncLeadCustomer(db, lead)
  return sendLeadMessage(db, lead, kind)
}

/** One message of the sequence, with every reason not to send it checked now. */
export async function sendLeadMessage(db: any, lead: any, kind: string): Promise<JobOutcome> {
  const def = messageFor(kind, lead.segment)
  if (!def) return { result: 'fail', error: `unknown message ${kind}` }
  if (lead.is_test) return { result: 'cancel', reason: 'test lead' }
  if (lead.closed_at) return { result: 'cancel', reason: 'lead closed' }
  if (!lead.contact_id) return { result: 'fail', error: 'the lead has no valid phone number' }

  const { data: contact } = await db
    .from('contacts')
    .select('id, name, phone, opt_in_status, is_blocked')
    .eq('id', lead.contact_id)
    .maybeSingle()
  if (!contact?.phone) return { result: 'fail', error: 'the lead has no valid phone number' }
  if (contact.opt_in_status === 'opted_out' || contact.is_blocked || (await isSuppressed(db, lead.user_id, contact.phone))) {
    return { result: 'cancel', reason: 'this number asked not to be contacted' }
  }

  const conversationId = await findOrCreateConversation(db, lead.user_id, contact.id)
  if (!conversationId) return { result: 'retry', error: 'could not open the conversation' }
  const { data: conv } = await db
    .from('conversations')
    .select('last_inbound_at, assigned_to, ai_paused')
    .eq('id', conversationId)
    .maybeSingle()

  if (def.nudge) {
    if (conv?.last_inbound_at && conv.last_inbound_at > lead.created_at) return { result: 'cancel', reason: 'they replied' }
    if (conv?.assigned_to || conv?.ai_paused) return { result: 'cancel', reason: 'a person is handling this chat' }
  }

  // The first message answers a form sent seconds ago, so it may go at any
  // hour. Everything timed by us waits for the day.
  if (!FIRST.includes(kind)) {
    const slot = nextFollowupSlot(new Date())
    if (slot) return { result: 'later', at: slot }
  }

  const vars = messageVars(def, lead, contact.name)
  const text = renderMessage(def.body, vars)
  const inWindow = canSendFreeText(conv?.last_inbound_at)
  if (!inWindow && !def.template) {
    return { result: 'fail', error: 'the 24-hour window is closed and this message has no template — write to them by hand' }
  }

  const sent = inWindow
    ? await sendWhatsApp(lead.user_id, contact.phone, { kind: 'text', body: text })
    : await sendTemplate(
        lead.user_id,
        contact.phone,
        def.template!,
        vars.length ? [{ type: 'body', parameters: vars.map((v) => ({ type: 'text' as const, text: v })) }] : undefined,
        'es'
      )
  if (!sent.ok) return { result: 'retry', error: sent.error }

  await db.from('messages').insert({
    user_id: lead.user_id,
    conversation_id: conversationId,
    contact_id: contact.id,
    sender_type: 'bot',
    content_type: inWindow ? 'text' : 'template',
    content: text,
    template_name: inWindow ? null : def.template,
    template_language: inWindow ? null : 'es',
    message_id: sent.wamid,
    status: 'sent',
  })
  await db
    .from('conversations')
    .update({ last_message_text: text.slice(0, 500), last_message_at: new Date().toISOString() })
    .eq('id', conversationId)
  return { result: 'done' }
}

/** What one sent message leads to. */
async function afterSent(db: any, lead: any, kind: string) {
  const { moveLead } = await import('./stages')
  const config = await getB2bConfig(db, lead.user_id)
  const next = (k: string, hours: number) =>
    enqueueJob(db, lead, k, { runAfter: new Date(Date.now() + hours * HOUR), held: !config.followups_enabled })

  if (FIRST.includes(kind)) {
    if (lead.stage === 'nuevo') await moveLead(db, lead.user_id, lead, 'contactado')
    await next(kind === 'M1' ? 'M2' : 'W2', 24)
  }
  // Day 3 counted from the lead, so two days after the day-1 reminder.
  if (kind === 'M2') await next('M3', 48)
  if (kind === 'M3') await moveLead(db, lead.user_id, lead, 'sin_respuesta')
}

/** A crash mid-send leaves a row running. Never resend it; say so instead. */
export async function flagStuckJobs(db: any): Promise<number> {
  const { data } = await db
    .from('b2b_jobs')
    .update({ status: 'failed', last_error: 'interrupted — check the chat before sending it again' })
    .eq('status', 'running')
    .lt('updated_at', new Date(Date.now() - 10 * 60_000).toISOString())
    .select('id, user_id, lead_id, kind')
  for (const j of data ?? []) {
    await notify(db, j.user_id, 'error', `${label(j.kind)} was interrupted. Check the chat before sending it again.`, `/leads?id=${j.lead_id}`)
  }
  return data?.length ?? 0
}
