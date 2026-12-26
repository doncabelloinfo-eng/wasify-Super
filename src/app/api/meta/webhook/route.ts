import { NextResponse, after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { safeEqual } from '@/lib/crypto'
import { maySpeakFor, webhookSigner } from '@/lib/meta/app'
import { notify } from '@/lib/contacts'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { fetchAndSaveLead } from '@/lib/b2b/leads'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * Meta Lead Ads → Leadnest. Separate from the WhatsApp webhook: this one is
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

/** The accounts whose Page a delivery names, with the secret of their own Meta app. */
async function accountsIn(db: any, payload: any): Promise<any[]> {
  const entries: any[] = Array.isArray(payload?.entry) ? payload.entry : []
  const pages = entries.flatMap((e) => [e?.id, ...(Array.isArray(e?.changes) ? e.changes : []).map((c: any) => c?.value?.page_id)])
  const ids = [...new Set(pages.map(String))].filter((id) => /^\d{5,20}$/.test(id)).slice(0, 50)
  const { data: owners } = await db.from('b2b_config').select('user_id').in('page_id', ids)
  const { data } = await db.from('whatsapp_config').select('user_id, app_secret').in('user_id', (owners ?? []).map((o: any) => o.user_id))
  return data ?? []
}

export async function POST(request: Request) {
  const raw = await request.text()
  let payload: any = null
  try {
    payload = JSON.parse(raw)
  } catch {
    /* refused below, after the signature */
  }
  const db = createServiceClient()
  const signer = await webhookSigner(raw, request.headers.get('x-hub-signature-256') ?? '', () => accountsIn(db, payload))
  if (signer === 'unconfigured') {
    console.error('[meta-webhook] no app secret is saved and META_APP_SECRET is not set — refusing all webhook traffic')
    return new NextResponse('Webhook signature verification is not configured', { status: 503 })
  }
  if (signer === 'invalid') return new NextResponse('Invalid signature', { status: 401 })
  if (!payload) return new NextResponse('Invalid JSON', { status: 400 })

  const work: Array<() => Promise<void>> = []
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen' || !change.value?.leadgen_id) continue
      const pageId = String(change.value.page_id ?? entry.id ?? '')
      const { data: owner } = await db.from('b2b_config').select('user_id, intake_enabled').eq('page_id', pageId).maybeSingle()
      if (owner ? !maySpeakFor(signer, owner.user_id) : signer !== 'any') continue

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
  let elsewhere = false
  try {
    const saved = await fetchAndSaveLead(db, await getB2bConfig(db, userId), String(value.leadgen_id), value.form_id ? String(value.form_id) : null)
    if (saved.status === 'other_form') {
      // A new campaign form that nobody chose here would otherwise lose its leads without a word.
      elsewhere = true
      error = `From form ${value.form_id ?? 'unknown'}, which is not the one chosen in Leads > Setup`
      await notify(db, userId, 'warning', `A lead arrived from another Meta form (${value.form_id ?? 'unknown'}) and was not saved. If that form is the right one, choose it in Leads > Setup: leads of the last 24 hours are then fetched.`, '/leads?tab=setup')
    }
  } catch (e: any) {
    error = String(e?.message ?? e)
    console.error('[meta-webhook] lead not saved', value.leadgen_id, error)
    await notify(db, userId, 'error', `A Meta lead arrived but could not be saved: ${error}. It is tried again every 15 minutes.`, '/leads?tab=setup')
  }
  if (logId) {
    await db.from('whatsapp_webhook_events')
      .update({ status: elsewhere ? 'ignored' : error ? 'failed' : 'processed', error, duration_ms: Date.now() - started }).eq('id', logId)
  }
}
