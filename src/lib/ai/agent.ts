import Anthropic from '@anthropic-ai/sdk'
import { isSuppressed, notify } from '@/lib/contacts'
import { sendEmail } from '@/lib/email/store'
import { previewText } from '@/lib/preview'
import { replySubject } from '@/lib/email/text'
import { mediaPath, MEDIA_BUCKET } from '@/lib/whatsapp/media-ref'
import { sendWhatsApp } from '@/lib/whatsapp/send'
import { canSendFreeText } from '@/lib/window'
import { getB2bConfig } from '@/lib/b2b/config'
import { HANDOFF_LINE, openHandoff } from '@/lib/b2b/handoff'
import { leadForContact } from '@/lib/b2b/leads'
import { DEFAULT_OFFER, offerOf } from '@/lib/b2b/offer'
import { moveLead } from '@/lib/b2b/stages'
import { callClaude, noCredit } from './claude'
import { checkReply } from './guard'
import { conversationBrief, systemPrompt, type HistoryMessage } from './prompt'
import { openFacts } from './spoken'
import { onCard, runTool, toolsFor, type ToolState } from './tools'
import { forPerson, whyUnread } from './voice'

/**
 * The Claude agent: reads the whole chat, answers the new messages.
 *
 * One run per conversation at a time (ai_lock_until), and a run that finds a
 * newer message steps aside for the run that message started — so several
 * quick messages get one answer, and a retry never gets a second one.
 *
 * WhatsApp and email share the chat but not the turn: each has its own newest
 * message. On email the agent only ever writes a draft for a person to send.
 */

export type Channel = 'whatsapp' | 'email'
export type AgentMode = 'draft' | 'first_contact' | 'full'
export type AgentOutcome = {
  status: 'sent' | 'draft' | 'handoff' | 'opted_out' | 'superseded' | 'skipped' | 'failed'
  reason?: string
}

const HISTORY_LIMIT = 200
const MAX_STEPS = 8
const MAX_IMAGES = 4
/** Claude refuses images above 5 MB once base64-encoded. */
const MAX_IMAGE_BYTES = 3_600_000
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
const LOCK_MS = 240_000

export const agentModel = () => process.env.ANTHROPIC_MODEL?.trim() || 'claude-sonnet-5-6'
export const agentConfigured = () => !!process.env.ANTHROPIC_API_KEY?.trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Row = HistoryMessage & { media_url: string | null; media_mime: string | null; status: string; is_internal_note: boolean }

export async function runAgent(
  db: any,
  input: { userId: string; conversationId: string; messageId: string | null; waitMs?: number; channel?: Channel }
): Promise<AgentOutcome> {
  const { userId, conversationId, channel = 'whatsapp' } = input
  // People send one thought in three messages. Let them finish.
  await sleep(input.waitMs ?? Number(process.env.AI_WAIT_MS ?? 8000))

  const newest = await newestInbound(db, conversationId, channel)
  if (!newest) return { status: 'skipped', reason: 'nothing to answer' }
  if (input.messageId && newest !== input.messageId) return { status: 'superseded' }

  if (!(await lock(db, conversationId))) return { status: 'skipped', reason: 'another run is answering this chat' }
  try {
    return await answer(db, { userId, conversationId, messageId: newest, channel })
  } catch (e: any) {
    console.error('[agent] run failed', e)
    await notify(db, userId, 'error', `The AI agent stopped with an error: ${String(e?.message ?? e).slice(0, 200)}`, inboxLink(conversationId, channel))
    return { status: 'failed', reason: String(e?.message ?? e) }
  } finally {
    await db.from('conversations').update({ ai_lock_until: null }).eq('id', conversationId)
  }
}

/** Ties (Meta stamps whole seconds) are broken by arrival, so every run agrees. */
async function newestInbound(db: any, conversationId: string, channel: Channel): Promise<string | null> {
  const { data } = await db
    .from('messages').select('id').eq('conversation_id', conversationId).eq('sender_type', 'customer').eq('channel', channel)
    // An out-of-office shows in the thread but asks for no answer.
    .is('email_meta->auto', null)
    .order('created_at', { ascending: false }).order('received_at', { ascending: false }).limit(1).maybeSingle()
  return data?.id ?? null
}

const inboxLink = (conversationId: string, channel: Channel) => `/inbox?c=${conversationId}${channel === 'email' ? '&ch=email' : ''}`

/** The lock expires by itself, so a crashed run cannot silence a chat. */
async function lock(db: any, conversationId: string): Promise<boolean> {
  for (let i = 0; i < 25; i++) {
    const now = new Date()
    const { data } = await db
      .from('conversations')
      .update({ ai_lock_until: new Date(now.getTime() + LOCK_MS).toISOString() })
      .eq('id', conversationId)
      .or(`ai_lock_until.is.null,ai_lock_until.lt.${now.toISOString()}`)
      .select('id')
    if (data?.length) return true
    await sleep(3000)
  }
  return false
}

async function answer(db: any, run: { userId: string; conversationId: string; messageId: string; channel: Channel }): Promise<AgentOutcome> {
  const { userId, conversationId, messageId, channel } = run
  const link = inboxLink(conversationId, channel)
  const started = Date.now()

  const [{ data: config }, { data: conv }, { data: rows }, { count: total }] = await Promise.all([
    db.from('chatbot_config').select('ai_enabled, ai_mode, ai_persona').eq('user_id', userId).maybeSingle(),
    db.from('conversations').select('contact_id, last_inbound_at, assigned_to, ai_paused').eq('id', conversationId).eq('user_id', userId).maybeSingle(),
    db.from('messages')
      .select('id, sender_type, content_type, content, template_name, media_filename, media_url, media_mime, status, is_internal_note, channel, automation, email_subject, voice, created_at')
      .eq('conversation_id', conversationId).order('created_at', { ascending: false }).order('received_at', { ascending: false }).limit(HISTORY_LIMIT),
    db.from('messages').select('id', { count: 'exact', head: true }).eq('conversation_id', conversationId),
  ])
  const blocked = whyNot(config, conv, channel)
  if (blocked) return { status: 'skipped', reason: blocked }

  const { data: contact } = await db
    .from('contacts').select('id, name, phone, email, chat_summary, opt_in_status, is_blocked').eq('id', conv.contact_id).maybeSingle()
  if (!contact) return { status: 'skipped', reason: 'contact not found' }
  if (contact.is_blocked || contact.opt_in_status === 'opted_out' || (await isSuppressed(db, userId, contact.phone))) {
    return { status: 'skipped', reason: 'contact opted out' }
  }

  const { data: done } = await db
    .from('ai_replies').select('id').eq('trigger_message_id', messageId).in('status', ['draft', 'sending', 'sent', 'discarded']).limit(1)
  if (done?.length) return { status: 'skipped', reason: 'already answered' }

  // Internal notes are for the team: the agent must not see or repeat them.
  // A message that never reached the contact is not part of the chat either.
  const messages: Row[] = (rows ?? [])
    .filter((m: Row) => !m.is_internal_note && !(m.sender_type !== 'customer' && m.status === 'failed'))
    .reverse()
  const { history, fresh } = splitHistory(messages, messageId, channel)

  const lead = await leadForContact(db, userId, contact.id)
  const mode: AgentMode = config.ai_mode ?? 'draft'
  const early = !lead || ['nuevo', 'contactado'].includes(lead.stage)
  const live = channel === 'whatsapp' && (mode === 'full' || (mode === 'first_contact' && early))
  const who = lead?.business_name || contact.name || (contact.phone ? `+${contact.phone}` : contact.email)

  const offer = offerOf(await getB2bConfig(db, userId))
  const state: ToolState = {
    db, userId, offer, contact, lead, conversationId, channel, amounts: [], handoff: null, optedOut: false, used: [],
    mediaRefs: fresh.filter((m) => m.content_type !== 'audio').map((m) => m.media_url).filter((r): r is string => !!mediaPath(r)), messages,
  }
  const log = { user_id: userId, conversation_id: conversationId, contact_id: contact.id, trigger_message_id: messageId, model: agentModel(), channel }

  const handoff = async (h: { reason: string; summary: string; suggestedReply: string | null; error?: string }, usage?: Usage): Promise<AgentOutcome> => {
    await openHandoff(db, userId, { conversationId, contactId: contact.id, who, channel, ...h })
    if (h.summary) await db.from('contacts').update({ chat_summary: h.summary, chat_summary_at: new Date().toISOString() }).eq('id', contact.id)
    await db.from('ai_replies').update({ status: 'superseded' }).eq('conversation_id', conversationId).eq('status', 'draft').eq('channel', channel)
    const sent = live ? await deliver(HANDOFF_LINE) : null
    await db.from('ai_replies').insert({
      ...log, ...usage, kind: 'handoff', status: sent?.ok ? 'sent' : live ? 'failed' : 'discarded',
      body: live ? HANDOFF_LINE : null, sent_message_id: sent?.id ?? null, tools: state.used,
      error: h.error ?? (sent && !sent.ok ? sent.error : null), duration_ms: Date.now() - started,
    })
    return { status: 'handoff', reason: h.reason }
  }
  const deliver = (body: string) => sendReply(db, { userId, conversationId, contact, body })

  /* ---------------- voice notes a person must listen to ---------------- */
  const note = fresh.find((m) => m.content_type === 'audio' && forPerson(m.voice))
  if (note) {
    const { text, meaning, seconds = 0 } = note.voice ?? {}
    return handoff({
      reason: text ? `Long voice note, ${Math.floor(seconds / 60)} min ${seconds % 60} s` : 'Voice note that could not be written down',
      summary: text ? meaning || `They said: "${text.slice(0, 400)}"` : `${whyUnread(note.voice)}. Listen to it and answer yourself.`,
      suggestedReply: null,
    })
  }

  /* ---------------- files Claude cannot open: a person must ---------------- */
  const { images, unreadable } = await loadImages(db, fresh)
  if (unreadable) {
    return handoff({
      reason: `${unreadable} that the AI cannot open`,
      summary: `${who} sent a ${unreadable.toLowerCase()}. Look at it and answer yourself.`,
      suggestedReply: null,
    })
  }

  const { data: faqs } = await db.from('chatbot_faqs').select('question, answer').eq('user_id', userId).eq('is_active', true).order('question')
  const spoken = openFacts(messages, fresh, onCard(state))
  const introduced = messages.some((m) => m.sender_type !== 'customer' && /asistente virtual/i.test(m.content ?? ''))
  const brief = conversationBrief({
    contact, lead, history, fresh, channel, brand: offer.brand, olderMessages: Math.max(0, (total ?? 0) - HISTORY_LIMIT), now: new Date(),
  })

  const usage: Usage = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }
  let body: string
  try {
    const result = await converse({
      system: systemPrompt({ offer, persona: config.ai_persona, faqs: faqs ?? [] }),
      content: [...images, { type: 'text', text: brief }],
      state, introduced, usage, spoken,
    })
    if (state.optedOut) {
      await db.from('ai_replies').insert({ ...log, ...usage, status: 'discarded', body: null, tools: state.used, duration_ms: Date.now() - started })
      return { status: 'opted_out' }
    }
    if (state.handoff) return handoff(state.handoff, usage)
    if (!result.ok) {
      return handoff({
        // Why the check refused it stays in the log; a person needs to know what was asked.
        reason: 'Needs an answer from you', error: result.error,
        summary: `${who} wrote: "${fresh.map((m: any) => previewText(m.content ?? '')).filter(Boolean).join(' / ').slice(0, 300)}"`,
        suggestedReply: result.text || null,
      }, usage)
    }
    body = result.text
  } catch (e: any) {
    const error = e instanceof Anthropic.APIError ? `Claude ${e.status ?? ''}: ${e.message}`.slice(0, 300) : String(e?.message ?? e).slice(0, 300)
    console.error('[agent] Claude failed', error)
    if (live) {
      return handoff({ reason: noCredit(e) ? 'Claude has no credit left' : 'Claude is not answering', error, summary: `${who} wrote and the AI could not answer. Answer yourself.`, suggestedReply: null }, usage)
    }
    await db.from('ai_replies').insert({ ...log, ...usage, status: 'failed', error, tools: state.used, duration_ms: Date.now() - started })
    await notify(db, userId, 'error', `The AI agent could not write a draft for ${who}: ${error}`, link)
    return { status: 'failed', reason: error }
  }

  /* ------------ the chat may have moved on while Claude was writing ------------ */
  if ((await newestInbound(db, conversationId, channel)) !== messageId) {
    await db.from('ai_replies').insert({ ...log, ...usage, status: 'superseded', body, tools: state.used, duration_ms: Date.now() - started })
    return { status: 'superseded' }
  }
  const { data: now } = await db.from('conversations').select('last_inbound_at, assigned_to, ai_paused').eq('id', conversationId).maybeSingle()
  const changed = whyNot(config, now, channel)
  if (changed) return { status: 'skipped', reason: changed }

  await db.from('ai_replies').update({ status: 'superseded' }).eq('conversation_id', conversationId).eq('status', 'draft').eq('channel', channel)
  const { data: reply, error } = await db
    .from('ai_replies')
    .insert({ ...log, ...usage, status: live ? 'sending' : 'draft', body, tools: state.used, duration_ms: Date.now() - started })
    .select('id').single()
  if (error) throw new Error(`reply not recorded: ${error.message}`)
  if (!live) {
    await notify(db, userId, 'info', `${channel === 'email' ? 'Email reply' : 'Reply'} waiting for your OK: ${who}`, link)
    return { status: 'draft' }
  }

  const sent = await deliver(body)
  await db.from('ai_replies')
    .update({ status: sent.ok ? 'sent' : 'failed', sent_body: sent.ok ? body : null, sent_message_id: sent.id, error: sent.ok ? null : sent.error, decided_at: new Date().toISOString() })
    .eq('id', reply.id)
  if (!sent.ok) {
    await notify(db, userId, 'error', `The AI reply to ${who} was not delivered: ${sent.error}`, `/inbox?c=${conversationId}`)
    return { status: 'failed', reason: sent.error }
  }
  if (state.lead?.stage === 'nuevo') await moveLead(db, userId, state.lead, 'contactado')
  return { status: 'sent' }
}

function whyNot(config: any, conv: any, channel: Channel): string | null {
  if (!config?.ai_enabled) return 'the AI is off'
  if (!conv) return 'conversation not found'
  if (conv.ai_paused) return 'the AI is off for this chat'
  if (conv.assigned_to) return 'a person has this chat'
  // Meta's rule, so only WhatsApp has it.
  if (channel === 'whatsapp' && !canSendFreeText(conv.last_inbound_at)) return 'the 24-hour window is closed'
  return null
}

/**
 * New = what the contact wrote since anyone last answered, and always the
 * message that started this run: Meta stamps messages with its own clock, so
 * one that arrived late can carry a time from before our last answer.
 */
export function splitHistory<T extends { id: string; sender_type: string; created_at: string; channel?: string | null }>(
  messages: T[], messageId: string, channel: Channel = 'whatsapp'
) {
  const here = (m: T) => (m.channel ?? 'whatsapp') === channel
  let last = -1
  // An answer by email does not answer what they asked on WhatsApp.
  messages.forEach((m, i) => { if (m.sender_type !== 'customer' && here(m)) last = i })
  // Whole seconds again: something written in the second we answered was
  // written while our answer was on its way, not before it.
  const lastSecond = last < 0 ? 0 : Math.floor(new Date(messages[last].created_at).getTime() / 1000) * 1000
  const isFresh = (m: T, i: number) =>
    m.sender_type === 'customer' && here(m) && (i > last || m.id === messageId || new Date(m.created_at).getTime() >= lastSecond)
  return { history: messages.filter((m, i) => !isFresh(m, i)), fresh: messages.filter(isFresh) }
}

/** Send and record one message from the assistant. Shared with draft approval. */
export async function sendReply(
  db: any,
  { userId, conversationId, contact, body, senderType = 'bot', email }: {
    userId: string; conversationId: string; contact: { id: string; phone: string; email?: string | null }; body: string; senderType?: 'bot' | 'agent'
    /** Set for a draft that answers an email: what it answers, and the draft's own id. */
    email?: { triggerId: string | null; replyId: string }
  }
): Promise<{ ok: true; id: string | null } | { ok: false; id: string | null; error: string }> {
  if (email) {
    const { data: trigger } = email.triggerId
      ? await db.from('messages').select('email_subject, email_meta').eq('id', email.triggerId).maybeSingle() : { data: null }
    const mailed = await sendEmail(db, userId, {
      // Back to the address they wrote from, which may not be the one we have saved.
      contact: { id: contact.id, email: trigger?.email_meta?.from ?? contact.email }, conversationId, senderType,
      subject: replySubject(trigger?.email_subject) || offerOf(await getB2bConfig(db, userId)).brand, text: body, idempotencyKey: `draft:${email.replyId}`,
      automation: senderType === 'bot' ? 'ai' : null,
    })
    return mailed.ok ? { ok: true, id: mailed.message?.id ?? null } : { ok: false, id: null, error: mailed.error }
  }
  const sent = await sendWhatsApp(userId, contact.phone, { kind: 'text', body })
  const { data: message } = await db
    .from('messages')
    .insert({
      user_id: userId, conversation_id: conversationId, contact_id: contact.id, sender_type: senderType, content_type: 'text', content: body,
      message_id: sent.ok ? sent.wamid : null, status: sent.ok ? 'sent' : 'failed', error_message: sent.ok ? null : sent.error,
      automation: senderType === 'bot' ? 'ai' : null,
    })
    .select('id').maybeSingle()
  if (!sent.ok) return { ok: false, id: message?.id ?? null, error: sent.error }
  await db.from('conversations').update({ last_message_text: body.slice(0, 500), last_message_at: new Date().toISOString() }).eq('id', conversationId)
  return { ok: true, id: message?.id ?? null }
}

/* ------------------------------------------------------------------ */
/* Talking to Claude                                                   */
/* ------------------------------------------------------------------ */

type Usage = { input_tokens: number; output_tokens: number; cached_tokens: number }

export async function converse(input: {
  system: string
  content: Anthropic.ContentBlockParam[]
  state: ToolState
  introduced: boolean
  usage: Usage
  /** Figures from a voice note that the answer has to check. */
  spoken?: string[]
}): Promise<{ ok: true; text: string } | { ok: false; text: string; error: string }> {
  const { state, usage } = input
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: input.content }]
  let corrected = false

  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await callClaude(state.userId, { maxRetries: 3, timeout: 60_000 }, {
      model: agentModel(),
      max_tokens: 8000,
      output_config: { effort: 'medium' },
      // Same bytes for every contact, so from the second chat on it is read
      // from the cache at a fraction of the price.
      system: [{ type: 'text', text: input.system, cache_control: { type: 'ephemeral' } }],
      tools: toolsFor((state.offer ?? DEFAULT_OFFER).teamLanguage),
      messages,
    })
    usage.input_tokens += res.usage.input_tokens + (res.usage.cache_creation_input_tokens ?? 0)
    usage.cached_tokens += res.usage.cache_read_input_tokens ?? 0
    usage.output_tokens += res.usage.output_tokens

    if (res.stop_reason === 'tool_use') {
      const results: Anthropic.ToolResultBlockParam[] = []
      for (const block of res.content) {
        if (block.type !== 'tool_use') continue
        const output = await runTool(state, block.name, block.input)
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(output) })
      }
      if (state.handoff || state.optedOut) return { ok: true, text: '' }
      messages.push({ role: 'assistant', content: res.content }, { role: 'user', content: results })
      continue
    }

    // refusal, max_tokens, schema_enforcement_failed…: nothing usable came back.
    if (res.stop_reason !== 'end_turn') return { ok: false, text: '', error: `Claude stopped with ${res.stop_reason}` }

    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim()
    const problems = checkReply({ text, segment: state.lead?.segment ?? null, toolAmounts: state.amounts, introduced: input.introduced, offer: state.offer, spoken: input.spoken })
    if (!problems.length) return { ok: true, text }
    if (corrected || !res.content.length) return { ok: false, text, error: problems.join('; ') }

    corrected = true
    messages.push(
      { role: 'assistant', content: res.content },
      { role: 'user', content: `Control automático: esa respuesta no se puede enviar porque ${problems.join('; ')}. Escribe otra vez solo el mensaje para el contacto, corregido, sin mencionar este aviso. Si no puedes contestar sin eso, usa handoff_to_human.` }
    )
  }
  return { ok: false, text: '', error: `no answer after ${MAX_STEPS} steps` }
}

async function loadImages(db: any, fresh: Row[]): Promise<{ images: Anthropic.ImageBlockParam[]; unreadable: string | null }> {
  const other: Record<string, string> = { video: 'Video', document: 'Document' }
  const bad = fresh.find((m) => other[m.content_type])
  if (bad) return { images: [], unreadable: other[bad.content_type] }

  const images: Anthropic.ImageBlockParam[] = []
  for (const m of fresh.filter((f) => f.content_type === 'image').slice(-MAX_IMAGES)) {
    const path = mediaPath(m.media_url)
    const mime = (m.media_mime ?? '').split(';')[0].trim() as (typeof IMAGE_TYPES)[number]
    const { data } = path && IMAGE_TYPES.includes(mime) ? await db.storage.from(MEDIA_BUCKET).download(path) : { data: null }
    if (!data || data.size > MAX_IMAGE_BYTES) return { images: [], unreadable: 'Photo' }
    images.push({
      type: 'image',
      source: { type: 'base64', media_type: mime, data: Buffer.from(await data.arrayBuffer()).toString('base64') },
    })
  }
  return { images, unreadable: null }
}

/* ------------------------------------------------------------------ */
/* Safety net                                                          */
/* ------------------------------------------------------------------ */

/**
 * Chats whose answer got lost: a deploy or a crash between Meta's delivery
 * and our reply. Only messages from after the AI was switched on — turning it
 * on must not wake up last week's conversations.
 */
export async function sweepUnanswered(db: any): Promise<{ answered: number }> {
  if (!agentConfigured()) return { answered: 0 }
  const { data: tenants } = await db.from('chatbot_config').select('user_id, ai_enabled_at').eq('ai_enabled', true)
  let answered = 0
  for (const t of tenants ?? []) {
    if (!t.ai_enabled_at) continue
    const dayAgo = new Date(Date.now() - 23 * 3_600_000).toISOString()
    const { data: convs } = await db
      .from('conversations').select('id, last_inbound_at').eq('user_id', t.user_id).eq('ai_paused', false).is('assigned_to', null)
      .gt('last_inbound_at', dayAgo > t.ai_enabled_at ? dayAgo : t.ai_enabled_at)
      .lt('last_inbound_at', new Date(Date.now() - 3 * 60_000).toISOString())
      .order('last_inbound_at', { ascending: true }).limit(50)

    for (const c of convs ?? []) {
      // Five full runs fit in one tick; the rest wait for the next one.
      if (answered >= 5) return { answered }
      const { data: last } = await db
        .from('messages').select('id, sender_type').eq('conversation_id', c.id).eq('channel', 'whatsapp').eq('is_internal_note', false).neq('status', 'failed')
        .order('created_at', { ascending: false }).order('received_at', { ascending: false }).limit(1).maybeSingle()
      if (last?.sender_type !== 'customer') continue
      const { data: tried } = await db.from('ai_replies').select('status').eq('trigger_message_id', last.id)
      if (tried?.some((r: any) => r.status !== 'failed') || (tried?.length ?? 0) >= 3) continue
      const outcome = await runAgent(db, { userId: t.user_id, conversationId: c.id, messageId: last.id, waitMs: 0 })
      if (['sent', 'draft', 'handoff'].includes(outcome.status)) answered++
    }
  }
  return { answered }
}
