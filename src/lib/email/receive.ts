import { after } from 'next/server'
import { findContactByEmail, findOrCreateConversation, findOrCreateEmailContact, logActivity, notify } from '@/lib/contacts'
import { sendPush } from '@/lib/push'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { onContactWrote } from '@/lib/b2b/leads'
import { cancelEmailJobs } from '@/lib/b2b/jobs'
import { runAgent } from '@/lib/ai/agent'
import { findStopKeyword, optOutContact } from '@/lib/engines/recovery'
import { getShopifyConfig } from '@/lib/shopify/admin'
import { MAX_MEDIA_BYTES, mediaStoragePath } from '@/lib/whatsapp/media'
import { MEDIA_BUCKET, toMediaRef } from '@/lib/whatsapp/media-ref'
import { fetchReceived, fetchReceivedFiles, type ReceivedFile } from './resend'
import { bumpEmail, suppressEmail } from './store'
import { cleanEmail, displayName, htmlToText, isAutomatic, newPartOf, stopLine, withoutTags } from './text'

/** What Resend tells us: how our own mail is doing, and mail that came in. */

export type EmailEvent = { type: string; created_at?: string; data: any }

/** 'retry' asks Resend to deliver the event again in a moment. */
export async function handleEmailEvent(db: any, userId: string, event: EmailEvent): Promise<'ok' | 'ignored' | 'retry'> {
  if (event.type === 'email.received') return receiveEmail(db, userId, event)
  return updateStatus(db, userId, event)
}

/* ------------------------------------------------------------------ */
/* Our own mail                                                        */
/* ------------------------------------------------------------------ */

const RANK: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 4 }
const STATUS: Record<string, string> = {
  'email.sent': 'sent', 'email.delivered': 'delivered', 'email.opened': 'read', 'email.clicked': 'read',
  'email.bounced': 'failed', 'email.failed': 'failed', 'email.suppressed': 'failed',
}

async function updateStatus(db: any, userId: string, event: EmailEvent): Promise<'ok' | 'ignored' | 'retry'> {
  const d = event.data ?? {}
  const complained = event.type === 'email.complained'
  const next = STATUS[event.type]
  if (!d.email_id || (!next && !complained)) return 'ignored'

  const { data: msg } = await db
    .from('messages').select('id, status, contact_id, conversation_id, email_meta')
    .eq('user_id', userId).eq('channel', 'email').eq('message_id', d.email_id).maybeSingle()
  if (!msg) {
    // "Sent" can overtake our own insert. Old and unknown is simply not ours.
    const age = Date.now() - new Date(event.created_at ?? d.created_at ?? 0).getTime()
    return age < 120_000 ? 'retry' : 'ignored'
  }

  const problem =
    event.type === 'email.bounced' ? `Not delivered: ${d.bounce?.message ?? 'the address refused it'}`
    : event.type === 'email.suppressed' ? `Not sent: ${d.suppressed?.message ?? 'this address refused our email before'}`
    : event.type === 'email.failed' ? `Not sent: ${d.failed?.reason ?? 'unknown reason'}`
    : complained ? 'Marked as spam by the recipient' : null

  const patch: Record<string, unknown> = {}
  if (next && (RANK[next] ?? 0) > (RANK[msg.status] ?? 0)) patch.status = next
  if (problem) patch.error_message = problem
  if (d.message_id && !msg.email_meta?.rfc_id) patch.email_meta = { ...msg.email_meta, rfc_id: d.message_id }
  if (Object.keys(patch).length) {
    const { error } = await db.from('messages').update(patch).eq('id', msg.id)
    if (error) throw new Error(`email status: ${error.message}`)
  }

  const to = cleanEmail(msg.email_meta?.to ?? d.to?.[0])
  const gone = event.type === 'email.suppressed' || (event.type === 'email.bounced' && !/^(temporary|transient)$/i.test(d.bounce?.type ?? ''))
  if (to && (gone || complained)) {
    await suppressEmail(db, userId, to, complained ? 'complaint' : 'bounce', problem)
    if (msg.contact_id) await cancelEmailJobs(db, userId, msg.contact_id, complained ? 'marked our email as spam' : 'the email address does not work')
  }
  if (problem) await notify(db, userId, 'warning', `Email to ${to ?? 'a contact'}: ${problem}`, `/inbox?c=${msg.conversation_id}&ch=email`)
  return 'ok'
}

/* ------------------------------------------------------------------ */
/* Mail that came in                                                   */
/* ------------------------------------------------------------------ */

const FULL_LIMIT = 20_000
const MAX_FILES = 10

async function receiveEmail(db: any, userId: string, event: EmailEvent): Promise<'ok' | 'ignored'> {
  const d = event.data ?? {}
  const config = await getB2bConfig(db, userId)
  const key = secretOf(config.email_api_key)
  const own = cleanEmail(config.email_address)
  if (!key || !own) return 'ignored'

  // One Resend account can receive for several domains; only ours belongs here.
  const domain = own.split('@')[1]
  const recipients: string[] = [...(d.to ?? []), ...(d.cc ?? []), ...(d.bcc ?? []), ...(d.received_for ?? [])]
  if (!recipients.some((r) => cleanEmail(r)?.endsWith(`@${domain}`))) return 'ignored'
  const from = cleanEmail(d.from)
  if (!from || from === own) return 'ignored'

  const { data: seen } = await db.from('messages').select('id').eq('user_id', userId).eq('message_id', d.email_id).maybeSingle()
  if (seen) return 'ok'

  const mail = await fetchReceived(key, d.email_id)
  if (!mail.ok) throw new Error(`the email could not be read: ${mail.error}`)
  const headers = Object.fromEntries(Object.entries(mail.data.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')]))
  const auto = isAutomatic(headers, from)
  const full = (withoutTags(mail.data.text ?? '').trim() || htmlToText(mail.data.html ?? '')).slice(0, FULL_LIMIT)
  const text = newPartOf(full)
  const name = displayName(headers.from) ?? displayName(d.from)
  const answered = [headers['in-reply-to'], headers.references].join(' ').match(/<[^<>\s]+>/g) ?? []

  const existing = await contactFor(db, userId, from, answered)
  const known = !!existing
  // A newsletter or an out-of-office from a stranger is not a new contact.
  if (!known && auto) return 'ignored'
  const contact = existing ?? (await findOrCreateEmailContact(db, userId, from, { name }))
  const conversationId = await findOrCreateConversation(db, userId, contact.id)
  if (!conversationId) throw new Error('could not open the conversation')

  const files = d.attachments?.length ? await fetchReceivedFiles(key, d.email_id) : null
  const at = event.created_at ?? new Date().toISOString()
  const row = {
    user_id: userId, conversation_id: conversationId, contact_id: contact.id, channel: 'email', sender_type: 'customer',
    sender_name: name, status: 'delivered', email_subject: String(d.subject ?? '').slice(0, 300) || null, created_at: at,
  }
  const { data: inserted, error } = await db.from('messages').insert({
    ...row, content_type: 'text', content: text, message_id: d.email_id,
    email_meta: {
      from, to: own, rfc_id: d.message_id ?? headers['message-id'] ?? null, ...(auto ? { auto: true } : {}), ...(full !== text ? { full } : {}),
    },
    error_message: files && !files.ok ? `The attached files could not be read: ${files.error}` : null,
  }).select('id').maybeSingle()
  if (error?.code === '23505') return 'ok'
  if (error) throw new Error(`email not saved: ${error.message}`)

  let newest: string | null = inserted?.id ?? null
  if (files?.ok) {
    // An inline logo from a signature is not something they sent us.
    const real = (files.data.data ?? []).filter((f) => !(f.content_disposition === 'inline' && (f.content_type ?? '').startsWith('image/') && (f.size ?? 0) < 20_000))
    for (const [i, file] of real.slice(0, MAX_FILES).entries()) newest = (await saveFile(db, { ...row, created_at: new Date(new Date(at).getTime() + i + 1).toISOString() }, d.email_id, file, i)) ?? newest
  }

  // An automatic answer shows in the thread, but nobody has written to us.
  await bumpEmail(db, conversationId, { text: text || d.subject || '[file]', at, inbound: !auto })
  if (auto) return 'ok'

  await logActivity(db, userId, { kind: 'message', title: `${contact.name || from} sent an email`, detail: (d.subject || text).slice(0, 80), contactId: contact.id })
  const link = `/inbox?c=${conversationId}&ch=email`
  after(() => sendPush(userId, { title: contact.name || from, body: d.subject || text, link, loud: true }))
  if (!known) await db.from('notifications').insert({ user_id: userId, kind: 'info', link, text: `New email from ${name ? `${name} (${from})` : from}: ${d.subject || text.slice(0, 80)}` })

  const line = stopLine(d.subject, text)
  const stop = line ? findStopKeyword(line, (await getShopifyConfig(userId))?.recovery_stop_keywords) : null
  if (stop) {
    if (contact.email?.toLowerCase() !== from) await suppressEmail(db, userId, from, 'stop', line)
    await optOutContact(db, userId, { contactId: contact.id, phone: contact.phone, keyword: stop, quote: line, source: 'email' })
    return 'ok'
  }
  await onContactWrote(db, userId, contact.id)

  const { data: ai } = await db.from('chatbot_config').select('ai_enabled').eq('user_id', userId).maybeSingle()
  if (ai?.ai_enabled && newest) {
    const messageId = newest
    after(() => runAgent(db, { userId, conversationId, messageId, channel: 'email' }))
  }
  return 'ok'
}

/**
 * Whose email this is. The thread decides first: a colleague answering from
 * another address still belongs to the business we wrote to.
 */
async function contactFor(db: any, userId: string, from: string, answered: string[]): Promise<any | null> {
  if (answered.length) {
    const { data } = await db
      .from('messages').select('contact_id, contacts:contact_id (id, name, phone, email)').eq('user_id', userId).eq('channel', 'email')
      .in('email_meta->>rfc_id', [...new Set(answered)].slice(-30)).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (data?.contacts) return data.contacts
  }
  return findContactByEmail(db, userId, from)
}

const KIND = (mime: string) => (/^image\/(jpeg|png|webp|gif)$/.test(mime) ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document')

/** One attachment becomes one message, exactly like a WhatsApp file. */
async function saveFile(db: any, row: any, emailId: string, file: ReceivedFile, index: number): Promise<string | null> {
  const mime = (file.content_type || 'application/octet-stream').split(';')[0].trim().toLowerCase()
  const name = (file.filename || 'file').slice(0, 120)
  let ref: string | null = null
  let size: number | null = null
  let problem: string | null = null
  try {
    if ((file.size ?? 0) > MAX_MEDIA_BYTES) throw new Error('larger than 50 MB')
    const res = await fetch(file.download_url, { cache: 'no-store', signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`download failed (${res.status})`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > MAX_MEDIA_BYTES) throw new Error('larger than 50 MB')
    const path = mediaStoragePath(row.user_id, `mail-${emailId}-${index}`, mime)
    const { error } = await db.storage.from(MEDIA_BUCKET).upload(path, bytes, { contentType: mime, upsert: true })
    if (error) throw new Error(error.message)
    ref = toMediaRef(path)
    size = bytes.length
  } catch (e: any) {
    problem = `The file could not be saved: ${e?.message ?? e}`
  }
  const { data } = await db.from('messages').insert({
    ...row, content_type: KIND(mime), content: '', media_url: ref, media_mime: mime, media_filename: name, media_size: size,
    message_id: `${emailId}:${index}`, error_message: problem,
  }).select('id').maybeSingle()
  return data?.id ?? null
}
