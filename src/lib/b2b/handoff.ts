import { notify } from '@/lib/contacts'
import { resolveApprovedTemplate, sendTemplate } from '@/lib/whatsapp/send'
import { ALERT_TEMPLATE } from './facts'
import { getB2bConfig } from './config'
import { workingMinutes } from './hours'

/** Getting a person into the chat, and making sure they come. */

export const HANDOFF_LINE = 'Te paso con una persona del equipo. Te responde por aquí lo antes posible.'
const SECOND_ALERT_AFTER_MINUTES = 120

/** Bell in the app, plus the owner's own WhatsApp when a number is set. */
export async function alertOwner(
  db: any,
  userId: string,
  alert: { who: string; reason: string; summary: string; link: string; urgent?: boolean }
) {
  await notify(db, userId, alert.urgent ? 'error' : 'warning', `${alert.who} — ${alert.reason}. ${alert.summary}`.trim(), alert.link)

  const { alert_phone: phone } = await getB2bConfig(db, userId)
  if (!phone) return
  if (!(await resolveApprovedTemplate(userId, ALERT_TEMPLATE.name, ALERT_TEMPLATE.language))) return
  // Template variables may not hold line breaks and may not be empty.
  const one = (v: string, max: number) => v.replace(/\s+/g, ' ').trim().slice(0, max) || '—'
  const sent = await sendTemplate(userId, phone, ALERT_TEMPLATE.name, [
    { type: 'body', parameters: [one(alert.who, 60), one(alert.reason, 80), one(alert.summary, 500)].map((text) => ({ type: 'text' as const, text })) },
  ], ALERT_TEMPLATE.language)
  if (!sent.ok) console.error('[handoff] WhatsApp alert not sent', sent.error)
}

export async function openHandoff(
  db: any,
  userId: string,
  h: { conversationId: string; contactId: string; who: string; reason: string; summary: string; suggestedReply: string | null; channel?: 'whatsapp' | 'email' }
): Promise<void> {
  // AI off for this chat first: whatever fails below, it must not keep talking.
  await db.from('conversations').update({ ai_paused: true }).eq('id', h.conversationId).eq('user_id', userId)

  const { data: open } = await db
    .from('chatbot_handoffs').select('id').eq('conversation_id', h.conversationId).is('resolved_at', null).limit(1)
  if (open?.length) return

  const { error } = await db.from('chatbot_handoffs').insert({
    user_id: userId,
    conversation_id: h.conversationId,
    contact_id: h.contactId,
    reason: h.reason,
    summary: h.summary,
    suggested_reply: h.suggestedReply,
  })
  if (error) console.error('[handoff] could not be recorded', error.message)
  await alertOwner(db, userId, { who: h.who, reason: h.reason, summary: h.summary, link: `/inbox?c=${h.conversationId}${h.channel === 'email' ? '&ch=email' : ''}` })
}

/**
 * A person wrote in the chat: the AI stops there, waiting drafts are dropped
 * and the timed reminders end. Called from every place a human sends.
 */
export async function personTookOver(db: any, userId: string, conversationId: string, contactId: string) {
  const now = new Date().toISOString()
  const { data: conv } = await db.from('conversations').select('assigned_to').eq('id', conversationId).maybeSingle()
  const patch: Record<string, unknown> = { ai_paused: true }
  if (!conv?.assigned_to) {
    const { data: self } = await db.from('agents').select('id').eq('user_id', userId).eq('is_self', true).limit(1).maybeSingle()
    if (self) patch.assigned_to = self.id
  }
  await db.from('conversations').update(patch).eq('id', conversationId).eq('user_id', userId)
  await db.from('ai_replies').update({ status: 'discarded', decided_at: now }).eq('conversation_id', conversationId).eq('status', 'draft')
  await db.from('chatbot_handoffs').update({ resolved_at: now }).eq('conversation_id', conversationId).is('resolved_at', null)
  await db.from('notifications').update({ read_at: now }).eq('user_id', userId).is('read_at', null).like('link', `%${conversationId}%`)

  const { dropReminders } = await import('@/lib/workflows/engine')
  const { data: leads } = await db.from('b2b_leads').select('id').eq('user_id', userId).eq('contact_id', contactId).is('closed_at', null)
  for (const l of leads ?? []) await dropReminders(db, l.id, 'a person is handling this chat')
}

/** Nobody answered within two working hours: say it once more, louder. */
export async function remindOpenHandoffs(db: any): Promise<{ reminded: number }> {
  const { data: open } = await db
    .from('chatbot_handoffs')
    .select('id, user_id, conversation_id, reason, summary, created_at, contacts:contact_id (name, phone)')
    .is('resolved_at', null)
    .is('second_alert_at', null)
    // Older rows predate this feature and were never waiting for anyone.
    .not('summary', 'is', null)
    .lt('created_at', new Date(Date.now() - SECOND_ALERT_AFTER_MINUTES * 60_000).toISOString())
    .limit(50)

  let reminded = 0
  for (const h of open ?? []) {
    const { data: settings } = await db.from('settings').select('business_hours, timezone').eq('user_id', h.user_id).maybeSingle()
    const waited = workingMinutes(new Date(h.created_at), new Date(), settings?.business_hours, settings?.timezone || 'Europe/Madrid')
    if (waited < SECOND_ALERT_AFTER_MINUTES) continue

    const { data: claimed } = await db
      .from('chatbot_handoffs').update({ second_alert_at: new Date().toISOString() })
      .eq('id', h.id).is('second_alert_at', null).select('id')
    if (!claimed?.length) continue
    await alertOwner(db, h.user_id, {
      who: h.contacts?.name || `+${h.contacts?.phone ?? ''}`,
      reason: `still waiting after 2 working hours (${h.reason})`,
      summary: h.summary ?? '',
      link: `/inbox?c=${h.conversation_id}`,
      urgent: true,
    })
    reminded++
  }
  return { reminded }
}
