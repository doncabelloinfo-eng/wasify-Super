import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { isAuthorizedCron, cronUnauthorizedBody } from '@/lib/cron'
import { getShopifyConfig } from '@/lib/shopify/admin'
import { syncStore } from '@/lib/shopify/sync'
import { recomputeRfm, refreshSegment } from '@/lib/engines/segments'
import { countOldRows, pruneOldRows, nullProcessedWebhookPayloads } from '@/lib/retention'
import { checkCredit } from '@/lib/ai/voice'
import { checkStorage, runCleanup } from '@/lib/b2b/cleanup'
import { getB2bConfig } from '@/lib/b2b/config'
import { syncPriceList } from '@/lib/b2b/shopify'
import { notify } from '@/lib/contacts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Vercel Pro allows 300 seconds. Every sweep below is idempotent, so a
// timeout mid-run is safe — the next call simply picks up where this one
// stopped.
export const maxDuration = 300

/**
 * Nightly maintenance: Shopify backfill, RFM scoring, static segment refresh,
 * and log pruning. Messaging sweeps live in /api/cron/tick — nothing here
 * sends a message.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    // The body names the header this deployment expects, so a misconfigured
    // scheduler diagnoses itself instead of silently never running.
    return NextResponse.json(cronUnauthorizedBody(), { status: 401 })
  }

  const db = createServiceClient()
  const started = Date.now()
  const results: Record<string, unknown> = {}
  const errors: string[] = []

  const { data: tenants } = await db.from('shopify_config').select('user_id').eq('connection_status', 'connected')

  /* ---- Shopify backfill, per tenant ---- */
  let synced = 0
  for (const tenant of tenants ?? []) {
    try {
      const config = await getShopifyConfig(tenant.user_id)
      if (!config) continue
      // The daily run also does RFM, segments and pruning inside the same
      // function, so sync gets a slice, not the whole window. The hourly
      // /api/cron/sync is the one that owns deep history work.
      await syncStore(db, config, { maxPages: 4, sinceDays: 30, budgetMs: 90_000 })
      synced++
    } catch (e: any) {
      errors.push(`sync ${tenant.user_id}: ${e?.message ?? e}`)
    }
  }
  results.storesSynced = synced

  /* ---- RFM + static segments, per tenant ---- */
  const { data: profiles } = await db.from('profiles').select('id')
  let scored = 0
  let segmentsRefreshed = 0

  for (const profile of profiles ?? []) {
    try {
      scored += await recomputeRfm(db, profile.id)
      const { data: segments } = await db
        .from('segments')
        .select('id')
        .eq('user_id', profile.id)
        .eq('is_dynamic', false)
      for (const segment of segments ?? []) {
        await refreshSegment(db, profile.id, segment.id)
        segmentsRefreshed++
      }
    } catch (e: any) {
      errors.push(`rfm ${profile.id}: ${e?.message ?? e}`)
    }
  }
  results.contactsScored = scored
  results.segmentsRefreshed = segmentsRefreshed

  /* ---- B2B desk: price list, storage alerts, cleanup ---- */
  const modes: string[] = []
  const reports: Record<string, any> = {}
  for (const profile of profiles ?? []) {
    try {
      const config = await getB2bConfig(db, profile.id)
      modes.push(config.retention_mode)
      if (config.price_list_id) {
        const prices = await syncPriceList(db, profile.id, config.price_list_id)
        if (!prices.ok) errors.push(`prices ${profile.id}: ${prices.error}`)
      }
      await checkStorage(db, profile.id)
      await checkCredit(db, profile.id)
      if (config.retention_mode !== 'off') reports[profile.id] = await runCleanup(db, profile.id, config.retention_mode)
    } catch (e: any) {
      errors.push(`b2b ${profile.id}: ${e?.message ?? e}`)
    }
  }

  /* ---- a Meta token about to end stops WhatsApp, leads and lead quality at once ---- */
  const week = new Date(Date.now() + 7 * 86400_000).toISOString()
  const { data: ending } = await db.from('whatsapp_config').select('user_id, meta_token_expires_at').lte('meta_token_expires_at', week)
  for (const row of ending ?? []) {
    const left = Math.ceil((Date.parse(row.meta_token_expires_at) - Date.now()) / 86400_000)
    await notify(db, row.user_id, 'error', `The Meta token ${left > 0 ? `ends in ${left} ${left === 1 ? 'day' : 'days'}` : 'has ended'}. Generate a new one and paste it in Integrations, or WhatsApp and new leads stop.`, '/integrations')
  }

  /* ---- retention (see src/lib/retention.ts for the measured why) ---- */
  // The webhook logs belong to no single account, so they are only deleted
  // once every account has said yes to deleting. Until then: counted.
  const deleting = modes.length > 0 && modes.every((m) => m === 'delete')
  const day = 86400_000
  const now = Date.now()
  try {
    results.retention = !deleting ? {
      mode: 'report — nothing was deleted',
      shopifyWebhookRows: await countOldRows(db, 'shopify_webhook_events', new Date(now - 7 * day).toISOString()),
      whatsappWebhookRows: await countOldRows(db, 'whatsapp_webhook_events', new Date(now - 7 * day).toISOString()),
      popupEvents: await countOldRows(db, 'popup_events', new Date(now - 30 * day).toISOString()),
    } : {
      // The 21 MB culprit: full webhook payloads. Heavy part first…
      payloadsNulled: await nullProcessedWebhookPayloads(db, new Date(now - 1 * day).toISOString()),
      whatsappPayloadsNulled: await nullProcessedWebhookPayloads(db, new Date(now - 1 * day).toISOString(), { table: 'whatsapp_webhook_events' }),
      // …then the log rows themselves at 7 days.
      shopifyWebhookRows: await pruneOldRows(db, 'shopify_webhook_events', new Date(now - 7 * day).toISOString()),
      whatsappWebhookRows: await pruneOldRows(db, 'whatsapp_webhook_events', new Date(now - 7 * day).toISOString()),
      // Zero today; the fastest row-count grower once the popup is live.
      popupEvents: await pruneOldRows(db, 'popup_events', new Date(now - 30 * day).toISOString()),
    }
  } catch (e: any) {
    errors.push(`retention: ${e?.message ?? e}`)
  }
  for (const [userId, report] of Object.entries(reports)) {
    await db.from('b2b_config')
      .upsert({ user_id: userId, retention_report: { ...report, logs: results.retention ?? null } }, { onConflict: 'user_id' })
  }

  return NextResponse.json({
    ok: errors.length === 0,
    duration_ms: Date.now() - started,
    results,
    ...(errors.length ? { errors } : {}),
  })
}

export const POST = GET
