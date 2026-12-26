import { NextResponse } from 'next/server'
import { withAuth, notFound } from '@/lib/api'
import { MEDIA_BUCKET, mediaPath } from '@/lib/whatsapp/media-ref'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

const LINK_SECONDS = 300

/**
 * Open the file attached to a message. Takes the MESSAGE id, never a path, so
 * RLS decides twice: the row must be yours, and so must the file.
 */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params

  return withAuth(async ({ supabase }) => {
    const { data: message } = await supabase.from('messages').select('media_url').eq('id', id).maybeSingle()

    const path = mediaPath(message?.media_url)
    if (!path) notFound('This message has no stored file')

    const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(path, LINK_SECONDS)
    if (error || !data) notFound('The file is no longer available')

    const response = NextResponse.redirect(data.signedUrl, 302)
    // Shorter than the link itself, so a cached redirect never points at a dead one.
    response.headers.set('Cache-Control', `private, max-age=${LINK_SECONDS - 60}`)
    return response
  })
}
