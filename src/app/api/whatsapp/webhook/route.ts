import { NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { configByPhoneNumberId } from '@/lib/whatsapp/graph'
import { saveInboundMedia } from '@/lib/whatsapp/media'
import { decrypt } from '@/lib/crypto'
import { maySpeakFor, webhookSigner, type Signer } from '@/lib/meta/app'
import { sanitizePhone } from '@/lib/phone'
import { addMeaning, checkCredit, dropRecording, forPerson, hearStored, whyUnread, type VoiceNote } from '@/lib/ai/voice'
import { keptOut } from '@/lib/block'
import { blockedRow, bumpConversation, findOrCreateContact, findOrCreateConversation, logActivity, notify } from '@/lib/contacts'
import { sendPush } from '@/lib/push'
import { dispatchInbound } from '@/lib/engines/dispatch'
import { onContactWrote } from '@/lib/b2b/leads'
import { onWhatsAppUndelivered } from '@/lib/b2b/jobs'
import type { InboundCtx, InboundMedia } from '@/lib/engines/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// A 50 MB file has to travel from Meta to storage before we answer, and the
// AI agent keeps working after the response inside the same limit.
export const maxDuration = 300

/* ------------------------------------------------------------------ */
/* GET — Meta's subscription handshake                                 */
/* ------------------------------------------------------------------ */

/**
 * Meta sends the verify token the merchant typed into the App dashboard.
 * We don't know which tenant it belongs to yet, so match it against every
 * tenant's decrypted verify_token.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const mode = url.searchParams.get('hub.mode')
  const token = url.searchParams.get('hub.verify_token')
  const challenge = url.searchParams.get('hub.challenge')

  if (mode !== 'subscribe' || !token || !challenge) {
    return new NextResponse('Bad Request', { status: 400 })
  }

  const db = createServiceClient()
  const { data } = await db.from('whatsapp_config').select('id, verify_token').not('verify_token', 'is', null)

  for (const row of data ?? []) {
    try {
      if (decrypt(row.verify_token) === token) {
        await db.from('whatsapp_config').update({ webhook_subscribed: true }).eq('id', row.id)
        return new NextResponse(challenge, { status: 200 })
      }
    } catch {
      /* unreadable token — skip this tenant */
    }
  }

  return new NextResponse('Forbidden', { status: 403 })
}

/* ------------------------------------------------------------------ */
/* POST — inbound messages + status callbacks                          */
/* ------------------------------------------------------------------ */

/** Forward-only ladder: a late 'sent' must never overwrite 'read'. */
const STATUS_RANK: Record<string, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  replied: 4,
  failed: 5,
}

/** The accounts a delivery names, by number or by WhatsApp account, with the secret of their own Meta app. */
async function accountsIn(db: any, payload: any): Promise<any[]> {
  const entries: any[] = Array.isArray(payload?.entry) ? payload.entry : []
  const ids = (list: unknown[]) => [...new Set(list.map(String))].filter((id) => /^\d{5,20}$/.test(id)).slice(0, 50)
  const phones = ids(entries.flatMap((e) => (Array.isArray(e?.changes) ? e.changes : []).map((c: any) => c?.value?.metadata?.phone_number_id)))
  const found = await Promise.all([
    db.from('whatsapp_config').select('user_id, app_secret').in('phone_number_id', phones),
    db.from('whatsapp_config').select('user_id, app_secret').in('waba_id', ids(entries.map((e) => e?.id))),
  ])
  return found.flatMap((r) => r.data ?? [])
}

export async function POST(request: Request) {
  const started = Date.now()

  // The signature is checked over the RAW bytes. Until it holds, the body only
  // says which account's secret to check it with.
  const raw = await request.text()
  let payload: any = null
  try {
    payload = JSON.parse(raw)
  } catch {
    /* refused below, after the signature */
  }
  const db = createServiceClient()
  const signer = await webhookSigner(raw, request.headers.get('x-hub-signature-256') ?? '', () => accountsIn(db, payload))

  // Fail CLOSED. An unverified webhook lets anyone who knows this URL inject
  // messages into a tenant's inbox, mark broadcasts read, or trigger COD
  // confirmations — so a missing secret must refuse traffic, not wave it through.
  if (signer === 'unconfigured') {
    console.error('[wa-webhook] no app secret is saved and META_APP_SECRET is not set — refusing all webhook traffic')
    return new NextResponse('Webhook signature verification is not configured', { status: 503 })
  }

  if (signer === 'invalid') return new NextResponse('Invalid signature', { status: 401 })
  if (!payload) return new NextResponse('Invalid JSON', { status: 400 })

  // Vercel recycles the lambda the moment we respond, so all work is awaited.
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      try {
        await handleChange(db, change, started, signer, String(entry.id ?? ''))
      } catch (e: any) {
        console.error('[wa-webhook] change failed', e)
        await db.from('whatsapp_webhook_events').insert({
          event_type: change.field ?? 'unknown',
          payload: change,
          status: 'failed',
          error: String(e?.message ?? e),
        })
      }
    }
  }

  return NextResponse.json({ received: true })
}

async function handleChange(db: any, change: any, started: number, signer: Signer, wabaId: string) {
  const value = change.value ?? {}
  const phoneNumberId = value.metadata?.phone_number_id

  // Template status updates arrive on a different field and carry no phone id.
  if (change.field === 'message_template_status_update') {
    await handleTemplateStatus(db, value, signer, wabaId)
    return
  }

  if (!phoneNumberId) return

  // Tenant routing FIRST — nothing else is safe to do before we know the owner.
  const config = await configByPhoneNumberId(phoneNumberId)
  if (!config) {
    await db.from('whatsapp_webhook_events').insert({
      event_type: change.field ?? 'messages',
      phone_number_id: phoneNumberId,
      payload: value,
      status: 'ignored',
      error: 'No tenant owns this phone_number_id',
    })
    return
  }

  const userId = config.user_id
  if (!maySpeakFor(signer, userId)) return

  const { data: logRow } = await db
    .from('whatsapp_webhook_events')
    .insert({
      user_id: userId,
      event_type: value.statuses ? 'statuses' : 'messages',
      phone_number_id: phoneNumberId,
      payload: value,
      status: 'received',
    })
    .select('id')
    .single()

  if (value.statuses?.length) await handleStatuses(db, userId, value.statuses)
  if (value.messages?.length) {
    await handleMessages(db, userId, config, value.messages, value.contacts ?? [])
  }

  if (logRow) {
    await db
      .from('whatsapp_webhook_events')
      .update({ status: 'processed', duration_ms: Date.now() - started })
      .eq('id', logRow.id)
  }
}

/* ---------------------------- statuses ------------------------------ */

async function handleStatuses(db: any, userId: string, statuses: any[]) {
  for (const s of statuses) {
    const wamid = s.id
    const next = s.status as string
    if (!wamid || !next) continue

    const at = s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : new Date().toISOString()
    const errorMessage = s.errors?.[0]?.title ?? s.errors?.[0]?.message ?? null
    const errorCode = s.errors?.[0]?.code ?? null

    /* messages — scoped by user_id so one tenant can never touch another's rows */
    const { data: msg } = await db
      .from('messages')
      .select('id, status, contact_id, automation')
      .eq('user_id', userId)
      .eq('message_id', wamid)
      .maybeSingle()

    if (msg && (STATUS_RANK[next] ?? -1) > (STATUS_RANK[msg.status] ?? -1)) {
      await db
        .from('messages')
        .update({
          status: next,
          ...(errorMessage ? { error_message: errorMessage, error_code: errorCode } : {}),
          ...(s.pricing
            ? {
                pricing_category: s.pricing.category ?? null,
                pricing_cost: s.pricing.billable === false ? 0 : null,
              }
            : {}),
        })
        .eq('id', msg.id)

      // A B2B message that never arrived goes by email instead. After the
      // answer to Meta: sending an email must not make it repeat this one.
      if (next === 'failed' && msg.automation) {
        after(() => onWhatsAppUndelivered(db, userId, msg, { code: errorCode, error: errorMessage }).catch((e) => console.error('[wa-webhook] email instead', e)))
      }
    }

    /* broadcast recipients */
    const { data: recipient } = await db
      .from('broadcast_recipients')
      .select('id, status, broadcast_id')
      .eq('user_id', userId)
      .eq('message_id', wamid)
      .maybeSingle()

    if (recipient && (STATUS_RANK[next] ?? -1) > (STATUS_RANK[recipient.status] ?? -1)) {
      const patch: Record<string, unknown> = { status: next }
      if (next === 'delivered') patch.delivered_at = at
      if (next === 'read') patch.read_at = at
      if (next === 'failed') {
        patch.failed_at = at
        patch.error_message = errorMessage
        patch.error_code = errorCode
      }
      await db.from('broadcast_recipients').update(patch).eq('id', recipient.id)
    }
  }
}

/* ---------------------------- messages ------------------------------ */

const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'] as const

async function handleMessages(db: any, userId: string, config: any, messages: any[], contacts: any[]) {
  for (const m of messages) {
    const from = sanitizePhone(m.from)
    if (!from) continue

    // Before anything is read, fetched or paid for.
    const blocked = await blockedRow(db, userId, from)
    if (blocked) {
      after(() => keptOut(db, userId, blocked, from))
      continue
    }

    const profileName = contacts.find((c: any) => sanitizePhone(c.wa_id) === from)?.profile?.name ?? null

    const contact = await findOrCreateContact(db, userId, from, {
      name: profileName,
      source: 'whatsapp',
    })
    if (!contact) continue

    const conversationId = await findOrCreateConversation(db, userId, contact.id)
    if (!conversationId) continue

    /* ---------- reactions are an edit of an existing message ---------- */
    if (m.type === 'reaction') {
      const { data: target } = await db
        .from('messages')
        .select('id')
        .eq('user_id', userId)
        .eq('message_id', m.reaction?.message_id)
        .maybeSingle()

      if (target && m.reaction?.emoji) {
        await db.from('message_reactions').upsert(
          { user_id: userId, message_id: target.id, emoji: m.reaction.emoji, by_type: 'customer' },
          { onConflict: 'message_id,emoji,by_type' }
        )
      }
      continue
    }

    /* ------------------------- normal message ------------------------ */
    let contentType = 'text'
    let content = ''
    let mediaUrl: string | null = null
    let mediaMime: string | null = null
    let mediaFilename: string | null = null
    let mediaSize: number | null = null
    let mediaError: string | null = null
    let inboundMedia: InboundMedia | null = null
    let voice: VoiceNote | null = null
    let interactiveReplyId: string | null = null

    if (m.type === 'text') {
      content = m.text?.body ?? ''
    } else if (MEDIA_TYPES.includes(m.type)) {
      contentType = m.type === 'sticker' ? 'sticker' : m.type
      // Meta delivers twice when it is in doubt. A recording that was already
      // read and deleted must not come back, nor be paid for again.
      if (m.type === 'audio') {
        const { data: known } = await db.from('messages').select('id').eq('user_id', userId).eq('message_id', m.id).maybeSingle()
        if (known) continue
      }
      const media = m[m.type] ?? {}
      content = media.caption ?? ''
      mediaMime = media.mime_type ?? null
      mediaFilename = media.filename ?? null
      if (media.id) {
        const saved = await saveInboundMedia(db, { userId, mediaId: media.id, token: config.token })
        if (saved.ok) {
          mediaUrl = saved.ref
          mediaSize = saved.size
        } else {
          mediaError = saved.reason
          console.error('[wa-webhook] media not saved', media.id, saved.reason)
        }
      }
      inboundMedia = { type: m.type, ref: mediaUrl, mime: mediaMime, filename: mediaFilename }
      // Before the message is saved, so the AI agent already finds the words.
      if (m.type === 'audio') voice = await hearStored(db, userId, mediaUrl, mediaMime)
    } else if (m.type === 'location') {
      contentType = 'location'
      const l = m.location ?? {}
      content = l.name || l.address || `${l.latitude}, ${l.longitude}`
    } else if (m.type === 'interactive') {
      contentType = 'interactive'
      const i = m.interactive ?? {}
      if (i.type === 'button_reply') {
        interactiveReplyId = i.button_reply?.id ?? null
        content = i.button_reply?.title ?? ''
      } else if (i.type === 'list_reply') {
        interactiveReplyId = i.list_reply?.id ?? null
        content = i.list_reply?.title ?? ''
      }
    } else if (m.type === 'button') {
      // Quick-reply tap on a template message.
      contentType = 'interactive'
      interactiveReplyId = m.button?.payload ?? null
      content = m.button?.text ?? ''
    } else {
      content = `[${m.type}]`
    }

    const createdAt = m.timestamp
      ? new Date(Number(m.timestamp) * 1000).toISOString()
      : new Date().toISOString()

    // Resolve a quoted message to our own row id, if we have it.
    let replyTo: string | null = null
    if (m.context?.id) {
      const { data: quoted } = await db
        .from('messages')
        .select('id')
        .eq('user_id', userId)
        .eq('message_id', m.context.id)
        .maybeSingle()
      replyTo = quoted?.id ?? null
    }

    const { data: inserted, error: insertError } = await db
      .from('messages')
      .insert({
        user_id: userId,
        conversation_id: conversationId,
        contact_id: contact.id,
        sender_type: 'customer',
        sender_name: profileName,
        content_type: contentType,
        content,
        media_url: mediaUrl,
        media_mime: mediaMime,
        media_filename: mediaFilename,
        media_size: mediaSize,
        ...(voice ? { voice } : {}),
        error_message: mediaError,
        message_id: m.id,
        reply_to_message_id: replyTo,
        interactive_reply_id: interactiveReplyId,
        status: 'delivered',
        created_at: createdAt,
      })
      .select('id')
      .maybeSingle()

    // Duplicate wamid = Meta retry. The unique index makes this a clean no-op.
    if (insertError && insertError.code === '23505') continue
    if (voice?.text && inserted?.id) {
      after(async () => {
        await addMeaning(db, userId, inserted.id, voice)
        if (!forPerson(voice)) await dropRecording(db, inserted.id, mediaUrl)
        await checkCredit(db, userId)
      })
    }
    after(() => sendPush(userId, {
      title: profileName || `+${contact.phone}`,
      body: content || (voice?.text ? `🎤 ${voice.text}` : `Sent a ${contentType === 'audio' ? 'voice message' : contentType}`),
      link: `/inbox?c=${conversationId}`, loud: true,
    }))

    await bumpConversation(db, conversationId, {
      text: content || (voice?.text ? `🎤 ${voice.text}` : `[${contentType}]`),
      at: createdAt,
      inbound: true,
    })

    // A reply from a broadcast recipient flips them to "replied".
    await markBroadcastReplied(db, userId, contact.id)

    /* ------------------------- dispatch chain ------------------------ */
    const ctx: InboundCtx = {
      db,
      userId,
      contactId: contact.id,
      conversationId,
      phone: contact.phone,
      text: content,
      interactiveReplyId,
      messageId: inserted?.id ?? null,
      media: inboundMedia,
    }

    const outcome = await dispatchInbound(ctx)

    // With the agent answering, it hands these over itself. Otherwise say so here.
    if (contentType === 'audio' && forPerson(voice)) {
      const { data: chat } = await db.from('conversations').select('ai_paused, assigned_to').eq('id', conversationId).maybeSingle()
      if (outcome !== 'chatbot' || chat?.ai_paused || chat?.assigned_to) {
        await notify(db, userId, 'warning', voice?.long
          ? `${profileName || `+${contact.phone}`} sent a long voice note. Listen to it and answer.`
          : `Voice note from ${profileName || `+${contact.phone}`} could not be written down: ${mediaError ?? whyUnread(voice)}. Listen to it and answer.`, `/inbox?c=${conversationId}`)
      }
    }

    // Any answer ends the timed reminders — except "stop", which has already
    // ended everything and must not re-open the lead.
    if (outcome !== 'opted_out') {
      try {
        await onContactWrote(db, userId, contact.id)
      } catch (e) {
        console.error('[wa-webhook] B2B lead not updated', e)
      }
    }

    await logActivity(db, userId, {
      kind: 'message',
      title: `${profileName || `+${contact.phone}`} sent a message`,
      detail: content.slice(0, 80),
      contactId: contact.id,
    })
  }
}

async function markBroadcastReplied(db: any, userId: string, contactId: string) {
  const { data: rows } = await db
    .from('broadcast_recipients')
    .select('id, status')
    .eq('user_id', userId)
    .eq('contact_id', contactId)
    .in('status', ['sent', 'delivered', 'read'])
    .order('created_at', { ascending: false })
    .limit(5)

  for (const r of rows ?? []) {
    await db
      .from('broadcast_recipients')
      .update({ status: 'replied', replied_at: new Date().toISOString() })
      .eq('id', r.id)
  }
}

/* ---------------------- template status update ---------------------- */

async function handleTemplateStatus(db: any, value: any, signer: Signer, wabaId: string) {
  const name = value.message_template_name
  const language = value.message_template_language
  const event = (value.event ?? '').toUpperCase()
  if (!name) return

  const status =
    event === 'APPROVED' ? 'APPROVED' : event === 'REJECTED' ? 'REJECTED' : event === 'PAUSED' ? 'PAUSED' : null
  if (!status) return

  // The same template name exists in more than one account.
  const { data: owners } = await db.from('whatsapp_config').select('user_id').eq('waba_id', wabaId)
  const users = (owners ?? []).map((o: any) => o.user_id).filter((id: string) => maySpeakFor(signer, id))
  if (!users.length) return

  let query = db.from('message_templates').update({
    status,
    rejected_reason: value.reason === 'NONE' ? null : value.reason ?? null,
    ...(status === 'APPROVED' ? { approved_at: new Date().toISOString() } : {}),
  })

  query = query.eq('name', name).in('user_id', users)
  if (language) query = query.eq('language', language)

  const { data: updated } = await query.select('user_id, name')

  for (const row of updated ?? []) {
    await db.from('notifications').insert({
      user_id: row.user_id,
      kind: status === 'APPROVED' ? 'success' : 'warning',
      text: `Template "${row.name}" was ${status.toLowerCase()} by Meta`,
      link: '/templates',
    })
  }
}
