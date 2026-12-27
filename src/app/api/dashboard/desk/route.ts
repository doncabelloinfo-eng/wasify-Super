import { withAuth } from '@/lib/api'
import { contactLabel } from '@/lib/phone'
import { CLOSED_STAGES, STAGES, type StageKey } from '@/lib/b2b/facts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export type Desk = {
  unread: { whatsapp: number; email: number }
  waiting: Array<{ id: string; who: string; why: string; link: string; at: string }>
  leads: { fresh: number; open: number; stages: Array<{ key: StageKey; name: string; count: number }> }
  sales: { month: number; total: number; orders: number }
}

const CONTACT = 'contacts:contact_id (name, phone, email)'

/** The B2B desk at a glance: what waits for a person, and how the leads stand. Test leads never count. */
export async function GET() {
  return withAuth(async ({ supabase }): Promise<Desk> => {
    const [convs, drafts, handoffs, leads, orders, held] = await Promise.all([
      supabase.from('conversations').select('unread_count, email_unread').or('unread_count.gt.0,email_unread.gt.0'),
      supabase.from('ai_replies').select(`id, conversation_id, channel, created_at, ${CONTACT}`).eq('status', 'draft').order('created_at', { ascending: false }).limit(30),
      supabase.from('chatbot_handoffs').select(`id, conversation_id, reason, created_at, conversations:conversation_id (${CONTACT})`)
        .is('resolved_at', null).not('summary', 'is', null).order('created_at', { ascending: false }).limit(30),
      supabase.from('b2b_leads').select(`id, business_name, stage, stage_at, verification, created_at, ${CONTACT}`).eq('is_test', false).is('duplicate_of', null).limit(5000),
      supabase.from('b2b_orders').select('total, paid_at, b2b_leads!inner (is_test)').eq('b2b_leads.is_test', false).gt('total', 0).not('paid_at', 'is', null).is('cancelled_at', null).limit(5000),
      // A workflow on "Ask me first" stops here until somebody presses Send now.
      supabase.from('b2b_jobs').select(`lead_id, run_after, b2b_leads!inner (id, business_name, is_test, ${CONTACT})`).eq('status', 'held').eq('b2b_leads.is_test', false)
        .lte('run_after', new Date().toISOString()).order('run_after', { ascending: false }).limit(500),
    ])
    const failed = [convs, drafts, handoffs, leads, orders, held].find((r) => r.error)
    if (failed) throw new Error(failed.error!.message)

    const all = leads.data ?? []
    const toSend = new Map<string, any[]>()
    for (const job of held.data ?? []) toSend.set(job.lead_id, [...(toSend.get(job.lead_id) ?? []), job])
    const waiting = [
      ...(handoffs.data ?? []).map((h: any) => ({
        id: h.id, who: contactLabel(h.conversations?.contacts), why: h.reason || 'The AI handed this chat to you', link: `/inbox?c=${h.conversation_id}`, at: h.created_at,
      })),
      ...(drafts.data ?? []).map((d: any) => ({
        id: d.id, who: contactLabel(d.contacts), why: 'Reply waiting for your OK', link: `/inbox?c=${d.conversation_id}${d.channel === 'email' ? '&ch=email' : ''}`, at: d.created_at,
      })),
      ...[...toSend.values()].map(([job, ...more]) => ({
        id: `send-${job.lead_id}`, who: job.b2b_leads.business_name || contactLabel(job.b2b_leads.contacts),
        why: more.length ? `${more.length + 1} messages wait for Send now` : 'A message waits for Send now', link: `/leads?id=${job.lead_id}`, at: job.run_after,
      })),
      ...all.filter((l) => l.verification === 'requested' && !CLOSED_STAGES.includes(l.stage)).map((l) => ({
        id: l.id, who: l.business_name || contactLabel((l as any).contacts), why: 'Business to verify', link: `/leads?id=${l.id}`, at: l.stage_at,
      })),
    ].sort((a, b) => b.at.localeCompare(a.at))

    const sum = (rows: any[]) => rows.reduce((s, o) => s + Number(o.total), 0)
    const paid = orders.data ?? []
    const month = new Date().toISOString().slice(0, 7)
    const week = Date.now() - 7 * 86_400_000
    return {
      unread: {
        whatsapp: (convs.data ?? []).reduce((s, c) => s + (c.unread_count ?? 0), 0),
        email: (convs.data ?? []).reduce((s, c) => s + (c.email_unread ?? 0), 0),
      },
      waiting,
      leads: {
        fresh: all.filter((l) => new Date(l.created_at).getTime() > week).length,
        open: all.filter((l) => !CLOSED_STAGES.includes(l.stage) && l.stage !== 'activo').length,
        stages: STAGES.map((s) => ({ key: s.key, name: s.name, count: all.filter((l) => l.stage === s.key).length })),
      },
      sales: { month: sum(paid.filter((o: any) => o.paid_at.startsWith(month))), total: sum(paid), orders: paid.length },
    }
  })
}
