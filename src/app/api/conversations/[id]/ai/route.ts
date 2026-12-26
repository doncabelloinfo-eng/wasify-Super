import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { leadForContact } from '@/lib/b2b/leads'
import { isSuppressed } from '@/lib/contacts'
import { emailSuppression } from '@/lib/email/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** What the AI bar above the message box needs. */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params
  const channel = new URL(request.url).searchParams.get('channel') === 'email' ? 'email' : 'whatsapp'
  return withAuth(async ({ supabase, userId }) => {
    const conv = await supabase.from('conversations').select('ai_paused, assigned_to, contact_id, contacts:contact_id (phone, email, opt_in_status, is_blocked)').eq('id', id).maybeSingle()
    if (!conv.data) notFound('Conversation not found')
    const contact = conv.data.contacts as any
    const [config, draft, handoff, lead, stopped] = await Promise.all([
      supabase.from('chatbot_config').select('ai_enabled, ai_mode').eq('user_id', userId).maybeSingle(),
      supabase.from('ai_replies').select('id, body, created_at').eq('conversation_id', id).eq('channel', channel).eq('status', 'draft').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('chatbot_handoffs').select('id, reason, summary, suggested_reply, created_at').eq('conversation_id', id).is('resolved_at', null).not('summary', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle(),
      leadForContact(supabase, userId, conv.data.contact_id),
      channel === 'email'
        ? contact?.email ? emailSuppression(supabase, userId, contact.email).catch(() => null) : null
        : contact?.opt_in_status === 'opted_out' || contact?.is_blocked || (contact?.phone && (await isSuppressed(supabase, userId, contact.phone))) ? 'stop' : null,
    ])
    return {
      enabled: !!config.data?.ai_enabled,
      mode: config.data?.ai_mode ?? 'draft',
      active: !!config.data?.ai_enabled && !conv.data.ai_paused && !conv.data.assigned_to && !stopped,
      /** They asked us to stop, or their address refuses our mail. */
      stopped,
      draft: draft.data ?? null,
      handoff: handoff.data ?? null,
      lead: lead ? { id: lead.id, stage: lead.stage, segment: lead.segment } : null,
    }
  })
}

/** The switch for one chat. On also means: nobody else is holding it. */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const { active } = await jsonBody<{ active: boolean }>(request)
    const now = new Date().toISOString()
    const { error } = await supabase.from('conversations')
      .update(active ? { ai_paused: false, assigned_to: null } : { ai_paused: true }).eq('id', id)
    if (error) badRequest(error.message)
    if (active) await supabase.from('chatbot_handoffs').update({ resolved_at: now }).eq('conversation_id', id).is('resolved_at', null)
    else await supabase.from('ai_replies').update({ status: 'discarded', decided_at: now }).eq('conversation_id', id).eq('status', 'draft')
    return { ok: true }
  })
}
