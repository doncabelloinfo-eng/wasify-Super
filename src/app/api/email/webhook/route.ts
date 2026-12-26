import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { secretOf } from '@/lib/b2b/config'
import { validSignature } from '@/lib/email/resend'
import { handleEmailEvent, type EmailEvent } from '@/lib/email/receive'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Resend → Wasify: delivery news and incoming mail. The tenant is in the
 * address (?t=) only to pick the secret; the signature is what proves it.
 */
export async function POST(request: Request) {
  const raw = await request.text()
  const userId = new URL(request.url).searchParams.get('t') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return new NextResponse('Not found', { status: 404 })

  const db = createServiceClient()
  const { data: config } = await db.from('b2b_config').select('email_webhook_secret').eq('user_id', userId).maybeSingle()
  const secret = secretOf(config?.email_webhook_secret)
  if (!secret || !validSignature(secret, request.headers, raw)) return new NextResponse('Invalid signature', { status: 401 })

  let event: EmailEvent
  try {
    event = JSON.parse(raw)
  } catch {
    return new NextResponse('Invalid JSON', { status: 400 })
  }

  // Any answer other than 2xx makes Resend deliver the event again, which is
  // what we want: every step above is safe to repeat.
  try {
    const result = await handleEmailEvent(db, userId, event)
    if (result === 'retry') return NextResponse.json({ received: false }, { status: 409 })
    return NextResponse.json({ received: true, result })
  } catch (e: any) {
    console.error('[email-webhook]', event?.type, e)
    return NextResponse.json({ error: 'could not be saved yet' }, { status: 500 })
  }
}
