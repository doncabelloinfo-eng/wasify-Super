import { withAuth, badRequest, jsonBody, notFound, HttpError } from '@/lib/api'
import { agentConfigured } from '@/lib/ai/agent'
import { AssistError, loadChat, writeFor } from '@/lib/ai/assist'
import { makeRateLimiter } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

type Params = { params: Promise<{ id: string }> }
const tooMany = makeRateLimiter(30, 60_000)
const MAX_CHARS = 4000

/** What a team member typed or said, as a message in the contact's language. Sends nothing. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ text?: string; channel?: string; needs_subject?: boolean }>(request)
    const said = String(body.text ?? '').trim()
    if (!said) badRequest('Write or say something first')
    if (said.length > MAX_CHARS) badRequest(`That is too long: ${MAX_CHARS} characters at most`)
    if (!agentConfigured()) badRequest('Add ANTHROPIC_API_KEY in Vercel first.')
    if (tooMany(userId)) throw new HttpError(429, 'Too many requests at once. Wait a minute.')
    const chat = await loadChat(supabase, userId, id)
    if (!chat) notFound('Conversation not found')
    try {
      return await writeFor(chat, { said, channel: body.channel === 'email' ? 'email' : 'whatsapp', needsSubject: !!body.needs_subject })
    } catch (e) {
      if (e instanceof AssistError) throw new HttpError(502, e.message)
      throw e
    }
  })
}
