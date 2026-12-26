import { isSuppressed, notify, findOrCreateConversation } from '@/lib/contacts'
import { canSendFreeText } from '@/lib/window'
import { sendTemplate, sendWhatsApp } from '@/lib/whatsapp/send'
import { emailSettings, emailSuppression, sendEmail } from '@/lib/email/store'
import { cleanEmail } from '@/lib/email/text'
import { baseKind, emailBody, isEmailKind, messageFor, messageVars, renderMessage, MESSAGES, type StageKey } from './facts'
import { getB2bConfig } from './config'
import { nextFollowupSlot } from './hours'
import { sendStageEvent } from './capi'
import { requestLeadCompany, syncLeadCustomer } from './shopify'

/**
 * Work that belongs to a lead and happens later, or may need a second try.
 *
 * unique(lead_id, kind) means a kind is queued once in a lead's life, and a
 * row is claimed (pending → running) before anything leaves. So a message can
 * be lost in a crash, never sent twice — the right way round for WhatsApp.
 *
 * WhatsApp goes first. When it cannot deliver, the same words go by email as
 * a job of their own ("E:M1"), so both show in the lead and in the inbox.
 */

const both = (kinds: string[]) => [...kinds, ...kinds.map((k) => `E:${k}`)]
export const NUDGES = both(Object.entries(MESSAGES).filter(([, m]) => m.nudge).map(([k]) => k))
/** Anything that is not work for Meta's dataset or for Shopify is a message. */
export const isMessageKind = (kind: string) => !/^(CAPI:|SHOPIFY)/.test(kind)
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
  const kinds = only.kinds ? both(only.kinds) : only.nudgesOnly ? NUDGES : null
  let query = db
    .from('b2b_jobs')
    .update({ status: 'cancelled', last_error: reason })
    .eq('lead_id', leadId)
    .in('status', ['held', 'pending'])
  if (kinds) query = query.in('kind', kinds)
  else if (only.messagesOnly) query = query.not('kind', 'like', 'CAPI:%').not('kind', 'like', 'SHOPIFY%')
  await query
}

/** Every order starts the reorder clock again; the previous one stops here. */
export async function cancelReorder(db: any, leadId: string, reason: string) {
  await db.from('b2b_jobs').update({ status: 'cancelled', last_error: reason })
    .eq('lead_id', leadId).in('status', ['held', 'pending']).like('kind', '%M10:%')
}

/** This address is no longer an option. WhatsApp messages are not affected. */
export async function cancelEmailJobs(db: any, userId: string, contactId: string, reason: string) {
  const { data } = await db.from('b2b_leads').select('id').eq('user_id', userId).eq('contact_id', contactId)
  if (!data?.length) return
  await db.from('b2b_jobs').update({ status: 'cancelled', last_error: reason })
    .in('lead_id', data.map((l: any) => l.id)).in('status', ['held', 'pending']).like('kind', 'E:%')
}

export type JobOutcome =
  | { result: 'done' }
  | { result: 'cancel'; reason: string }
  | { result: 'later'; at: Date }
  | { result: 'retry'; error: string; code?: number }
  | { result: 'fail'; error: string; code?: number }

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

  if (outcome.result === 'retry' && attempts >= MAX_ATTEMPTS) outcome = { ...outcome, result: 'fail' }

  // One more try covers a hiccup at Meta. After that, email — the lead asked
  // us something and should not wait for WhatsApp to work again.
  let byEmail: any = null
  if (lead && isMessageKind(job.kind) && !isEmailKind(job.kind) && (outcome.result === 'fail' || outcome.result === 'retry')) {
    if (outcome.result === 'fail' || attempts >= 2 || NO_USE_RETRYING.includes(outcome.code ?? 0)) {
      byEmail = await queueEmail(db, lead, job.kind)
      if (byEmail) outcome = { result: 'cancel', reason: `WhatsApp could not deliver it (${outcome.error}). Sent by email instead` }
    }
  }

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
  // Now, not at the next tick: the first message has a minute to arrive.
  if (byEmail) return runJob(db, byEmail)
  return outcome
}

const label = (kind: string) =>
  kind.startsWith('CAPI:') ? 'Meta lead-quality event'
    : kind === 'SHOPIFY_CUSTOMER' ? 'Shopify customer'
    : kind === 'SHOPIFY_REQUEST' ? 'Shopify company request'
    : `${isEmailKind(kind) ? 'Email' : 'Message'} ${baseKind(kind)}`

/**
 * Meta errors that a second try cannot change: not on WhatsApp, held back by
 * Meta's own limits or tests, or our account is blocked.
 */
const NO_USE_RETRYING = [131026, 131049, 130472, 131031, 368]
/** They switched off marketing from us in WhatsApp. Email is not a way round. */
const REFUSED_BY_THEM = 131050

/** The same message by email. Null when email is off or not possible. */
async function queueEmail(db: any, lead: any, kind: string): Promise<any | null> {
  try {
    const config = await getB2bConfig(db, lead.user_id)
    if (!config.email_fallback_enabled || !(await emailSettings(db, lead.user_id)) || !lead.contact_id) return null
    const { data: contact } = await db.from('contacts').select('email').eq('id', lead.contact_id).maybeSingle()
    const to = cleanEmail(contact?.email)
    if (!to || (await emailSuppression(db, lead.user_id, to))) return null
    const id = await enqueueJob(db, lead, `E:${kind}`)
    if (!id) return null
    const { data: job } = await db.from('b2b_jobs').select('*').eq('id', id).maybeSingle()
    return job
  } catch (e) {
    console.error('[b2b-jobs] email instead of WhatsApp not queued', e)
    return null
  }
}

/** Could this contact get the messages by email if WhatsApp is no option? */
export async function canEmailLead(db: any, lead: any, email: string | null | undefined): Promise<boolean> {
  const to = cleanEmail(email)
  const config = await getB2bConfig(db, lead.user_id)
  return !!to && config.email_fallback_enabled && !!(await emailSettings(db, lead.user_id)) && !(await emailSuppression(db, lead.user_id, to))
}

/**
 * Meta accepts a message first and says minutes later that it never arrived.
 * Called by the WhatsApp webhook with the message that failed.
 */
export async function onWhatsAppUndelivered(
  db: any,
  userId: string,
  message: { contact_id: string | null; automation: string | null },
  failure: { code: number | null; error: string | null }
) {
  const kind = message.automation
  if (!kind || !message.contact_id || !isMessageKind(kind) || isEmailKind(kind) || !messageFor(kind, null)) return
  const { data: job } = await db
    .from('b2b_jobs').select('id, lead_id, b2b_leads!inner(contact_id)').eq('user_id', userId).eq('kind', kind)
    .eq('b2b_leads.contact_id', message.contact_id).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (!job) return
  const { data: lead } = await db.from('b2b_leads').select('*').eq('id', job.lead_id).maybeSingle()
  if (!lead) return

  const why = failure.error ?? 'WhatsApp could not deliver it'
  const email = failure.code === REFUSED_BY_THEM ? null : await queueEmail(db, lead, kind)
  await db.from('b2b_jobs')
    .update({ status: 'failed', last_error: email ? `Not delivered (${why}). Sent by email instead` : `Not delivered: ${why}` })
    .eq('id', job.id)
  if (email) await runJob(db, email)
  else await notify(db, userId, 'warning', `${label(kind)} did not reach ${lead.business_name || 'a B2B lead'}: ${why}`, `/leads?id=${lead.id}`)
}

async function perform(db: any, lead: any, kind: string): Promise<JobOutcome> {
  if (kind.startsWith('CAPI:')) return sendStageEvent(db, lead, kind.slice(5) as StageKey)
  if (kind === 'SHOPIFY_CUSTOMER') return syncLeadCustomer(db, lead)
  if (kind === 'SHOPIFY_REQUEST') {
    const res = await requestLeadCompany(db, lead)
    return res.ok ? { result: 'done' } : { result: res.final ? 'fail' : 'retry', error: res.error }
  }
  return sendLeadMessage(db, lead, kind)
}

/** One message of the sequence, with every reason not to send it checked now. */
export async function sendLeadMessage(db: any, lead: any, kind: string): Promise<JobOutcome> {
  const byEmail = isEmailKind(kind)
  const def = messageFor(kind, lead.segment)
  if (!def) return { result: 'fail', error: `unknown message ${kind}` }
  if (lead.is_test) return { result: 'cancel', reason: 'test lead' }
  // M3 itself closes the lead, so its email copy finds it closed already.
  const goodbye = byEmail && baseKind(kind) === 'M3' && lead.stage === 'sin_respuesta'
  if (lead.closed_at && !goodbye) return { result: 'cancel', reason: 'lead closed' }
  if (!lead.contact_id) return { result: 'fail', error: 'the lead has no phone number and no email' }

  const { data: contact } = await db
    .from('contacts')
    .select('id, name, phone, email, opt_in_status, is_blocked')
    .eq('id', lead.contact_id)
    .maybeSingle()
  if (!contact) return { result: 'fail', error: 'the contact no longer exists' }
  if (contact.opt_in_status === 'opted_out' || contact.is_blocked || (await isSuppressed(db, lead.user_id, contact.phone))) {
    return { result: 'cancel', reason: 'this person asked not to be contacted' }
  }
  if (!byEmail && !contact.phone) return { result: 'fail', error: 'the lead has no valid phone number' }

  const conversationId = await findOrCreateConversation(db, lead.user_id, contact.id)
  if (!conversationId) return { result: 'retry', error: 'could not open the conversation' }
  const { data: conv } = await db
    .from('conversations')
    .select('last_inbound_at, email_last_inbound_at, assigned_to, ai_paused')
    .eq('id', conversationId)
    .maybeSingle()

  const wrote = [conv?.last_inbound_at, conv?.email_last_inbound_at].some((at) => at && at > lead.created_at)
  // Somebody who writes to us may be answered. Otherwise the tick in the form decides.
  if (lead.source === 'meta_form' && !lead.consent && !wrote) return { result: 'cancel', reason: 'the form gave no permission for WhatsApp and email' }
  if (def.nudge) {
    if (wrote) return { result: 'cancel', reason: 'they replied' }
    if (conv?.assigned_to || conv?.ai_paused) return { result: 'cancel', reason: 'a person is handling this chat' }
  }

  // The first message answers a form sent seconds ago, so it may go at any
  // hour. Everything timed by us waits for the day.
  if (!FIRST.includes(baseKind(kind))) {
    const slot = nextFollowupSlot(new Date())
    if (slot) return { result: 'later', at: slot }
  }

  const vars = messageVars(def, lead, contact.name)
  const text = renderMessage(def.body, vars)

  if (byEmail) {
    const mailed = await sendEmail(db, lead.user_id, {
      contact, conversationId, subject: def.subject, text: emailBody(text), senderType: 'bot', automation: kind,
      idempotencyKey: `${lead.id}:${kind}`,
    })
    return mailed.ok ? { result: 'done' } : { result: mailed.final ? 'fail' : 'retry', error: mailed.error }
  }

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
  if (!sent.ok) {
    if (sent.code === REFUSED_BY_THEM) return { result: 'cancel', reason: 'they switched off our marketing messages in WhatsApp' }
    return { result: 'retry', error: sent.error, code: sent.code }
  }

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
    automation: kind,
  })
  await db
    .from('conversations')
    .update({ last_message_text: text.slice(0, 500), last_message_at: new Date().toISOString() })
    .eq('id', conversationId)
  return { result: 'done' }
}

/** What one sent message leads to, whichever way it went. */
async function afterSent(db: any, lead: any, sentKind: string) {
  if (!isMessageKind(sentKind)) return
  const kind = baseKind(sentKind)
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
  if (kind === 'M9' && lead.stage === 'kit_recibido') await moveLead(db, lead.user_id, lead, 'cuenta')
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
