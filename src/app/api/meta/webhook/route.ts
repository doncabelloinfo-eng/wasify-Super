import { NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { hmacHex, safeEqual } from '@/lib/crypto'
import { notify } from '@/lib/contacts'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { fetchAndSaveLead } from '@/lib/b2b/leads'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Meta Lead Ads → Wasify. Separate from the WhatsApp webhook: this one is
 * subscribed to a PAGE, and finds its tenant by Page ID.
 */

/** Meta's subscription handshake. */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const token = url.searchParams.get('hub.verify_token')
  const challenge = url.searchParams.get('hub.challenge')
  if (url.searchParams.get('hub.mode') !== 'subscribe' || !token || !challenge) {
    return new NextResponse('Bad Request', { status: 400 })
  }
  const { data } = await createServiceClient().from('b2b_config').select('verify_token').not('verify_token', 'is', null)
  const known = (data ?? []).some((row: any) => {
    const secret = secretOf(row.verify_token)
    return !!secret && safeEqual(secret, token)
  })
  return known ? new NextResponse(challenge, { status: 200 }) : new NextResponse('Forbidden', { status: 403 })
}

export async function POST(request: Request) {
  const raw = await request.text()
  const appSecret = process.env.META_APP_SECRET
  if (!appSecret) {
    console.error('[meta-webhook] META_APP_SECRET is not set — refusing all webhook traffic')
    return new NextResponse('Webhook signature verification is not configured', { status: 503 })
  }
  if (!safeEqual(request.headers.get('x-hub-signature-256') ?? '', `sha256=${hmacHex(appSecret, raw)}`)) {
    return new NextResponse('Invalid signature', { status: 401 })
  }

  let payload: any
  try {
    payload = JSON.parse(raw)
  } catch {
    return new NextResponse('Invalid JSON', { status: 400 })
  }

  const db = createServiceClient()
  const work: Array<() => Promise<void>> = []
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen' || !change.value?.leadgen_id) continue
      const pageId = String(change.value.page_id ?? entry.id ?? '')
      const { data: owner } = await db.from('b2b_config').select('user_id, intake_enabled').eq('page_id', pageId).maybeSingle()

      // Logged before the answer goes out: if saving fails later, the row and
      // the 15-minute check both still know about the lead.
      const { data: row } = await db
        .from('whatsapp_webhook_events')
        .insert({
          user_id: owner?.user_id ?? null,
          event_type: 'leadgen',
          payload: change.value,
          status: owner?.intake_enabled ? 'received' : 'ignored',
          error: !owner ? 'No tenant owns this Page' : owner.intake_enabled ? null : 'Lead intake is switched off',
        })
        .select('id').single()
      if (owner?.intake_enabled) work.push(() => receive(db, owner.user_id, change.value, row?.id))
    }
  }
  if (work.length) after(async () => { for (const run of work) await run() })
  return NextResponse.json({ received: true })
}

async function receive(db: any, userId: string, value: any, logId: string | undefined) {
  const started = Date.now()
  let error: string | null = null
  try {
    await fetchAndSaveLead(db, await getB2bConfig(db, userId), String(value.leadgen_id), value.form_id ? String(value.form_id) : null)
  } catch (e: any) {
    error = String(e?.message ?? e)
    console.error('[meta-webhook] lead not saved', value.leadgen_id, error)
    await notify(db, userId, 'error', `A Meta lead arrived but could not be saved: ${error}. It is tried again every 15 minutes.`, '/leads?tab=setup')
  }
  if (logId) {
    await db.from('whatsapp_webhook_events')
      .update({ status: error ? 'failed' : 'processed', error, duration_ms: Date.now() - started }).eq('id', logId)
  }
}
