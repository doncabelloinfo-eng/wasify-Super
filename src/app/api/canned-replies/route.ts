import { withAuth, jsonBody, badRequest } from '@/lib/api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  return withAuth(async ({ supabase }) => {
    const { data } = await supabase.from('canned_replies').select('*').order('shortcut')
    return { cannedReplies: data ?? [] }
  })
}

export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ id?: string; shortcut: string; body: string; language?: string }>(request)
    const shortcut = (body.shortcut ?? '').trim().replace(/^\//, '')
    const text = (body.body ?? '').trim()
    if (!shortcut || !text) badRequest('Shortcut and message text are both required')

    const row = { shortcut, body: text, language: body.language || 'es' }
    const { data, error } = await (body.id
      ? supabase.from('canned_replies').update(row).eq('id', body.id)
      : supabase.from('canned_replies').insert({ user_id: userId, ...row })
    ).select('*').single()

    // Saving over another reply without a word would lose its text.
    if (error?.code === '23505') badRequest(`There is already a quick reply called /${shortcut}`)
    if (error) badRequest(error.message)
    return { cannedReply: data }
  })
}

export async function DELETE(request: Request) {
  return withAuth(async ({ supabase }) => {
    const id = new URL(request.url).searchParams.get('id')
    if (!id) badRequest('id is required')
    const { error } = await supabase.from('canned_replies').delete().eq('id', id)
    if (error) badRequest(error.message)
    return { ok: true }
  })
}
