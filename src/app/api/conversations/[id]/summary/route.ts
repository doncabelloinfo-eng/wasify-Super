import { withAuth, notFound, HttpError } from '@/lib/api'
import { agentConfigured } from '@/lib/ai/agent'
import { AssistError, loadChat, summarize } from '@/lib/ai/assist'
import { makeRateLimiter } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

type Params = { params: Promise<{ id: string }> }
const tooMany = makeRateLimiter(30, 60_000)

async function current(db: any, id: string) {
  const [{ data: conv }, { data: last }, { data: inbound }] = await Promise.all([
    db.from('conversations').select('ai_summary, ai_summary_for, ai_summary_at, contacts:contact_id (is_blocked)').eq('id', id).maybeSingle(),
    db.from('messages').select('id, sender_type').eq('conversation_id', id).or('sender_type.eq.customer,status.neq.failed')
      .order('created_at', { ascending: false }).order('received_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('messages').select('id').eq('conversation_id', id).eq('sender_type', 'customer').limit(1).maybeSingle(),
  ])
  return { conv, last, inbound: !!inbound }
}

/** The saved summary, and whether the chat has moved on since. */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const { conv, last, inbound } = await current(supabase, id)
    if (!conv) notFound('Conversation not found')
    return {
      summary: conv.ai_summary ?? null,
      at: conv.ai_summary_at,
      // Our own messages alone need no summary, and a blocked number is not worth one.
      stale: agentConfigured() && !conv.contacts?.is_blocked && inbound && !!last && last.id !== conv.ai_summary_for,
      waiting: last?.sender_type === 'customer',
    }
  })
}

export async function POST(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    if (!agentConfigured()) throw new HttpError(400, 'Add ANTHROPIC_API_KEY in Vercel first.')
    if (tooMany(userId)) throw new HttpError(429, 'Too many summaries at once. Wait a minute.')
    const chat = await loadChat(supabase, userId, id)
    if (!chat) notFound('Conversation not found')
    const newest = chat.messages.at(-1)
    if (!newest) return { summary: null, at: null }
    try {
      const summary = await summarize(chat)
      const at = new Date().toISOString()
      const { error } = await supabase.from('conversations').update({ ai_summary: summary, ai_summary_for: newest.id, ai_summary_at: at }).eq('id', id)
      if (error) console.error('[summary] not saved', error.message)
      return { summary, at }
    } catch (e) {
      if (e instanceof AssistError) throw new HttpError(502, e.message)
      throw e
    }
  })
}
