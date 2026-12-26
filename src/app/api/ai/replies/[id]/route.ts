import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { sendReply } from '@/lib/ai/agent'
import { canSendFreeText } from '@/lib/window'
import { leadForContact } from '@/lib/b2b/leads'
import { moveLead } from '@/lib/b2b/stages'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** Send or drop a draft. Approving one keeps the AI on in that chat. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const { action, body } = await jsonBody<{ action: 'send' | 'discard'; body?: string }>(request)
    const now = new Date().toISOString()
    const { data: draft } = await supabase
      .from('ai_replies').select('id, body, channel, trigger_message_id, conversation_id, contacts:contact_id (id, phone, email, opt_in_status, is_blocked), conversations:conversation_id (last_inbound_at)').eq('id', id).maybeSingle()
    if (!draft) notFound('That draft no longer exists')

    const text = (body ?? draft.body ?? '').trim()
    const contact = draft.contacts as any
    const byEmail = draft.channel === 'email'
    if (action === 'send') {
      if (!text) badRequest('The message is empty')
      if (contact?.opt_in_status === 'opted_out' || contact?.is_blocked) badRequest('This contact asked not to be written to')
      if (!byEmail && !canSendFreeText((draft.conversations as any)?.last_inbound_at)) {
        badRequest('The 24-hour window has expired — send an approved template instead.', { code: 'window_expired' })
      }
    }

    // Take it before sending: a second click must find nothing to send.
    const { data: taken } = await supabase.from('ai_replies')
      .update({ status: action === 'send' ? 'sending' : 'discarded', decided_at: now }).eq('id', id).eq('status', 'draft').select('id')
    if (!taken?.length) badRequest('That draft was already handled, or a newer message replaced it')
    if (action !== 'send') return { ok: true }

    const sent = await sendReply(supabase, {
      userId, conversationId: draft.conversation_id, contact, body: text,
      ...(byEmail ? { email: { triggerId: draft.trigger_message_id, replyId: id } } : {}),
    })
    await supabase.from('ai_replies')
      .update({ status: sent.ok ? 'sent' : 'failed', sent_body: sent.ok ? text : null, sent_message_id: sent.id, error: sent.ok ? null : sent.error }).eq('id', id)
    if (!sent.ok) badRequest(sent.error, { code: 'send_failed' })

    const lead = await leadForContact(supabase, userId, contact.id)
    if (lead?.stage === 'nuevo') await moveLead(supabase, userId, lead, 'contactado')
    return { ok: true }
  })
}
