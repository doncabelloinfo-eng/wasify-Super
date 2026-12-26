import { withAuth, badRequest, notFound, HttpError } from '@/lib/api'
import { addMeaning, hearStored, voiceConfigured } from '@/lib/ai/voice'
import { makeRateLimiter } from '@/lib/rate-limit'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 90

type Params = { params: Promise<{ id: string }> }
const tooMany = makeRateLimiter(20, 60_000)

/** Reads a voice note that has no text yet: older ones, and ones that failed. */
export async function POST(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    // Through RLS, so only the owner's own message is ever found.
    const { data: m } = await supabase.from('messages').select('id, content_type, media_url, media_mime, voice').eq('id', id).maybeSingle()
    if (!m) notFound('Message not found')
    if (m.content_type !== 'audio' || !m.media_url) badRequest('This is not a voice message')
    if (!voiceConfigured()) badRequest('Add GROQ_API_KEY in Vercel first.')
    if (tooMany(userId)) throw new HttpError(429, 'Too many voice messages at once. Wait a minute.')

    const db = createServiceClient()
    let voice = m.voice?.text ? m.voice : await hearStored(db, m.media_url, m.media_mime)
    if (!m.voice?.text) await db.from('messages').update({ voice }).eq('id', m.id).eq('user_id', userId)
    if (voice?.text && !voice.meaning) voice = await addMeaning(db, m.id, voice)
    return { voice }
  })
}
