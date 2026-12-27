import { withAuth, badRequest, HttpError } from '@/lib/api'
import { checkCredit, testVoice, voiceConfigured, voiceKeyMissing } from '@/lib/ai/voice'
import { makeRateLimiter } from '@/lib/rate-limit'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 45

const tooMany = makeRateLimiter(10, 60_000)

/** "Check now" on the AI Chatbot page: does the key work, and how much credit is left. */
export async function POST() {
  return withAuth(async ({ userId }) => {
    if (!voiceConfigured()) badRequest(voiceKeyMissing())
    if (tooMany(userId)) throw new HttpError(429, 'Checked often enough. Wait a minute.')
    const [test, report] = await Promise.all([testVoice(), checkCredit(createServiceClient(), userId, true)])
    return { test, report }
  })
}
