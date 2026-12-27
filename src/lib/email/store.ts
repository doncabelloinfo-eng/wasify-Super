import { hmacHex, safeEqual } from '@/lib/crypto'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { offerOf } from '@/lib/b2b/offer'
import { siteUrl } from '@/lib/site-url'
import { sendViaResend } from './resend'
import { cleanEmail, replySubject, textToHtml, withoutTags } from './text'

/** Sending email and keeping it in the same thread table as WhatsApp. */

export type EmailSettings = { key: string; address: string; from: string }

/** Null until the address and the key are saved AND email is switched on. */
export async function emailSettings(db: any, userId: string): Promise<EmailSettings | null> {
  const config = await getB2bConfig(db, userId)
  const key = secretOf(config.email_api_key)
  if (!config.email_enabled || !key || !config.email_address) return null
  const name = (config.email_from_name || offerOf(config).brand).replace(/["<>\r\n]/g, '').trim()
  return { key, address: config.email_address, from: `${name} <${config.email_address}>` }
}

/* ------------------------------------------------------------------ */
/* Who may not be written to                                           */
/* ------------------------------------------------------------------ */

export type SuppressReason = 'bounce' | 'complaint' | 'unsubscribe' | 'stop'

export async function emailSuppression(db: any, userId: string, email: string): Promise<SuppressReason | null> {
  const { data, error } = await db
    .from('email_suppressions').select('reason').eq('user_id', userId).eq('email', email.toLowerCase()).maybeSingle()
  // Not knowing is not permission.
  if (error) throw new Error(`email block list: ${error.message}`)
  return data?.reason ?? null
}

export async function suppressEmail(db: any, userId: string, email: string, reason: SuppressReason, detail?: string | null) {
  const { error } = await db.from('email_suppressions').upsert(
    { user_id: userId, email: email.toLowerCase(), reason, detail: detail?.slice(0, 300) ?? null },
    { onConflict: 'user_id,email' }
  )
  if (error) throw new Error(`email block list: ${error.message}`)
}

/** Signed with our own key, so the link works for one contact and nobody else's. */
const unsubscribeSignature = (contactId: string) => hmacHex(process.env.ENCRYPTION_KEY ?? '', `unsubscribe:${contactId}`).slice(0, 32)
export const unsubscribeUrl = (contactId: string) => `${siteUrl() ?? ''}/api/email/unsubscribe?c=${contactId}&s=${unsubscribeSignature(contactId)}`
export const validUnsubscribe = (contactId: string, signature: string) => !!process.env.ENCRYPTION_KEY && safeEqual(signature, unsubscribeSignature(contactId))

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

export type EmailResult =
  | { ok: true; message: any }
  /** `final`: trying again later cannot help. */
  | { ok: false; error: string; final: boolean }

export async function sendEmail(
  db: any,
  userId: string,
  msg: {
    contact: { id: string; email?: string | null }
    conversationId: string
    subject: string
    text: string
    senderType: 'bot' | 'agent'
    /** Which flow message this is. Automatic mail also carries the unsubscribe link. */
    automation?: string | null
    idempotencyKey: string
  }
): Promise<EmailResult> {
  const settings = await emailSettings(db, userId)
  if (!settings) return { ok: false, error: 'Email is not set up or is switched off (B2B leads › Setup)', final: false }
  const to = cleanEmail(msg.contact.email)
  if (!to) return { ok: false, error: 'This contact has no valid email address', final: true }
  const subject = msg.subject.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!subject) return { ok: false, error: 'Write a subject first', final: true }

  const blocked = await emailSuppression(db, userId, to)
  // Asking us to stop ends automatic mail. A person may still answer a question.
  const askedToStop = blocked === 'unsubscribe' || blocked === 'stop'
  if (blocked && !(askedToStop && msg.senderType === 'agent')) return { ok: false, error: BLOCKED[blocked], final: true }

  // The AI's answer to their own email is not a mailing.
  const automatic = msg.senderType === 'bot' && !!msg.automation && msg.automation !== 'ai'
  const leave = automatic ? unsubscribeUrl(msg.contact.id) : null
  const sent = await sendViaResend(settings.key, {
    from: settings.from,
    to,
    subject,
    text: leave ? `${msg.text}\n\n--\nSi no quieres recibir más emails: ${leave}` : msg.text,
    html: textToHtml(msg.text, leave ? { note: 'Recibes este email porque nos enviaste una solicitud.', link: leave, label: 'No quiero recibir más emails' } : undefined),
    headers: {
      ...(await threadHeaders(db, msg.conversationId, subject)),
      ...(leave ? { 'List-Unsubscribe': `<${leave}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}),
    },
  }, msg.idempotencyKey)
  if (!sent.ok) return { ok: false, error: sent.error, final: sent.status === 422 }

  const { data: message, error } = await db.from('messages').insert({
    user_id: userId, conversation_id: msg.conversationId, contact_id: msg.contact.id, channel: 'email',
    sender_type: msg.senderType, content_type: 'text', content: msg.text, automation: msg.automation ?? null,
    email_subject: subject, email_meta: { from: settings.address, to }, message_id: sent.data.id, status: 'sent',
  }).select('*').maybeSingle()
  // It has left. Failing here would send it a second time.
  if (error) console.error('[email] sent but not recorded', sent.data.id, error.message)
  await bumpEmail(db, msg.conversationId, { text: msg.text, at: new Date().toISOString(), inbound: false })
  return { ok: true, message }
}

const BLOCKED: Record<SuppressReason, string> = {
  bounce: 'This address does not exist or refused our email before',
  complaint: 'This person marked our email as spam, so we do not write to them again',
  unsubscribe: 'This person unsubscribed from our emails',
  stop: 'This person asked not to be contacted',
}

const base = (subject: string | null | undefined) => replySubject(subject).replace(/^((re|rv|aw)\s*:\s*)+/i, '').toLowerCase()

/** Keeps an answer in the same thread in the other person's mail program. */
async function threadHeaders(db: any, conversationId: string, subject: string): Promise<Record<string, string>> {
  const { data } = await db
    .from('messages').select('email_subject, email_meta').eq('conversation_id', conversationId).eq('channel', 'email')
    .not('email_meta->>rfc_id', 'is', null).order('created_at', { ascending: false }).limit(20)
  const ids = (data ?? []).filter((m: any) => base(m.email_subject) === base(subject)).map((m: any) => m.email_meta.rfc_id as string)
  return ids.length ? { 'In-Reply-To': ids[0], References: [...new Set(ids)].reverse().join(' ') } : {}
}

/** The email side of a conversation. Never touches the WhatsApp columns. */
export async function bumpEmail(db: any, conversationId: string, e: { text: string; at: string; inbound: boolean }) {
  const patch: Record<string, unknown> = {
    email_last_text: withoutTags(e.text).replace(/\s+/g, ' ').trim().slice(0, 500),
    email_last_at: e.at,
  }
  if (e.inbound) {
    const { data } = await db.from('conversations').select('email_unread').eq('id', conversationId).maybeSingle()
    Object.assign(patch, { email_last_inbound_at: e.at, email_unread: (data?.email_unread ?? 0) + 1, status: 'open' })
  }
  const { error } = await db.from('conversations').update(patch).eq('id', conversationId)
  if (error) console.error('[email] conversation not updated', error.message)
}
