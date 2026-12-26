import { createClient } from '@/lib/supabase/server'
import { ToastProvider } from '@/components/ui'
import { InboxClient } from './InboxClient'
import type { Agent, MessageTemplate } from '@/lib/types'

export const dynamic = 'force-dynamic'

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string; ch?: string }> }) {
  const supabase = await createClient()
  const { c, ch } = await searchParams

  const [agentsRes, cannedRes, templatesRes, emailRes] = await Promise.all([
    supabase.from('agents').select('*').order('is_self', { ascending: false }).order('name'),
    supabase.from('canned_replies').select('id, shortcut, body').order('shortcut'),
    supabase
      .from('message_templates')
      .select('id, name, language, category, status, body_text, header_text, footer_text, buttons')
      .eq('status', 'APPROVED')
      .order('name'),
    // Only whether email can be sent; the key itself never leaves the server.
    supabase.from('b2b_config').select('user_id').eq('email_enabled', true).not('email_address', 'is', null).not('email_api_key', 'is', null).maybeSingle(),
  ])

  const agents = (agentsRes.data ?? []) as Agent[]
  const selfAgentId = agents.find((a) => a.is_self)?.id ?? null

  return (
    <ToastProvider>
      <InboxClient
        agents={agents}
        selfAgentId={selfAgentId}
        link={c ? { id: c, channel: ch === 'email' ? 'email' : 'whatsapp' } : null}
        emailReady={!!emailRes.data}
        cannedReplies={cannedRes.data ?? []}
        templates={(templatesRes.data ?? []) as MessageTemplate[]}
      />
    </ToastProvider>
  )
}
