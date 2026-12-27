import { withAuth, badRequest, HttpError } from '@/lib/api'
import { transcribe, voiceConfigured, voiceKeyMissing } from '@/lib/ai/voice'
import { makeRateLimiter } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const tooMany = makeRateLimiter(20, 60_000)

/** What a team member just dictated, as text. The recording is not kept. */
export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    if (!voiceConfigured()) badRequest(voiceKeyMissing())
    if (tooMany(userId)) throw new HttpError(429, 'Too many recordings at once. Wait a minute.')
    const audio = (await request.formData().catch(() => null))?.get('audio')
    if (!(audio instanceof Blob)) badRequest('No recording arrived')
    const heard = await transcribe(audio, audio.type, 'team')
    if (!heard.ok) throw new HttpError(422, heard.error)
    return { text: heard.text }
  })
}
