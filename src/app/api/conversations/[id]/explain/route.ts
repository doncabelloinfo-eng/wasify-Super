import { withAuth, badRequest, jsonBody, HttpError } from '@/lib/api'
import { agentConfigured } from '@/lib/ai/agent'
import { AssistError, explainText } from '@/lib/ai/assist'
import { getB2bConfig } from '@/lib/b2b/config'
import { offerOf } from '@/lib/b2b/offer'
import { makeRateLimiter } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const tooMany = makeRateLimiter(30, 60_000)
const MAX_CHARS = 6000

/** What a text that is about to be sent says, in the team's language. Sends nothing. */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const { text } = await jsonBody<{ text?: string }>(request)
    const message = String(text ?? '').trim()
    if (!message) badRequest('There is no text to explain')
    if (message.length > MAX_CHARS) badRequest(`That is too long: ${MAX_CHARS} characters at most`)
    if (!agentConfigured()) badRequest('Add ANTHROPIC_API_KEY in Vercel first.')
    if (tooMany(userId)) throw new HttpError(429, 'Too many requests at once. Wait a minute.')
    try {
      return { meaning: await explainText(userId, message, offerOf(await getB2bConfig(supabase, userId))) }
    } catch (e) {
      if (e instanceof AssistError) throw new HttpError(502, e.message)
      throw e
    }
  })
}
