import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { withToken } from '@/lib/shopify/admin'
import { webhookSender } from '@/lib/shopify/app'
import { startCodConfirmation, upsertOrderFromWebhook, refreshContactRollups } from '@/lib/engines/cod'
import { upsertCheckoutFromWebhook, ensureCheckoutRecovery } from '@/lib/engines/recovery'
import { logActivity, notify } from '@/lib/contacts'
import { COMPLIANCE_TOPICS } from '@/lib/shopify/webhooks'
import { phonesMatch, sanitizePhone, extractShopifyPhone } from '@/lib/phone'
import { removeFilesOf } from '@/lib/whatsapp/media'
import { forgetLead } from '@/lib/b2b/cleanup'
import { cancelJobs } from '@/lib/b2b/jobs'
import { handleB2bFulfillment, handleB2bOrder, handleCompanyApproved, handleCompanyContact } from '@/lib/b2b/orders'

const CONSUMER_TOPICS = /^(orders|checkouts|carts|fulfillments|products|inventory_levels|customers)\//

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const started = Date.now()

  // HMAC is computed over the RAW body bytes — parse only after verifying.
  const raw = await request.text()
  const hmac = request.headers.get('x-shopify-hmac-sha256') ?? ''
  const topic = request.headers.get('x-shopify-topic') ?? ''
  const domain = request.headers.get('x-shopify-shop-domain') ?? ''

  // The secret belongs to the app this store is connected with, so the store
  // is looked up first. Nothing of the message is used before it is verified.
  const db = createServiceClient()
  const { data: row } = domain
    ? await db.from('shopify_config').select('*').eq('store_domain', domain).maybeSingle()
    : { data: null }

  // Fail closed for the same reason as the WhatsApp webhook: without the
  // secret we cannot tell a real Shopify delivery from a forged one.
  const sender = webhookSender(row, raw, hmac)
  if (sender === 'unconfigured') {
    console.error('[shopify-webhook] no Shopify app secret is set — refusing all webhook traffic')
    return new NextResponse('Webhook signature verification is not configured', { status: 503 })
  }
  if (sender === 'unknown') return new NextResponse('Invalid HMAC', { status: 401 })
  // An app this store used before the current one. Its orders arrive a second
  // time through the current app, and its uninstall must not end the connection
  // or erase the store. What a customer asks about their own data still counts.
  if (sender === 'previous' && !/^customers\/(redact|data_request)$/.test(topic)) return NextResponse.json({ received: true, skipped: 'sent by an app that is no longer connected' })

  let payload: any
  try {
    payload = JSON.parse(raw)
  } catch {
    return new NextResponse('Invalid JSON', { status: 400 })
  }

  // withToken() returns null unless a usable ACCESS TOKEN decrypts,
  // which is right for every topic that calls back into Shopify. The GDPR
  // topics are the exception: shop/redact is delivered ~48 hours AFTER the app
  // is uninstalled, and app/uninstalled has already nulled the token by then.
  // Resolving those by domain alone is what makes erasure actually happen.
  const isCompliance = (COMPLIANCE_TOPICS as readonly string[]).includes(topic)
  const config = isCompliance ? row : await withToken(row)

  // An order or a parcel of a B2B lead matters whatever the switch below says.
  if (config && !isCompliance) {
    try {
      if (topic.startsWith('orders/')) await handleB2bOrder(db, config.user_id, payload)
      else if (topic.startsWith('fulfillments/')) await handleB2bFulfillment(db, config.user_id, payload)
    } catch (e) {
      console.error('[shopify-webhook] B2B', topic, e)
      // Every step in there can be repeated, so let Shopify send it again.
      return NextResponse.json({ received: false, retry: true }, { status: 500 })
    }
  }

  // B2B only: acknowledge and forget. Not even the log keeps the payload —
  // it is a consumer's name, address and basket.
  if (!isCompliance && (config as any)?.consumer_import_enabled === false && CONSUMER_TOPICS.test(topic)) {
    return NextResponse.json({ received: true, skipped: 'consumer import is off' })
  }

  // Log every delivery — the Integrations screen renders this table.
  const { data: logRow } = await db
    .from('shopify_webhook_events')
    .insert({
      user_id: config?.user_id ?? null,
      topic,
      store_domain: domain,
      shopify_id: payload?.id != null ? String(payload.id) : null,
      payload,
      status: config ? 'received' : 'ignored',
      error: config ? null : 'No tenant owns this store domain',
    })
    .select('id')
    .single()

  if (!config) return NextResponse.json({ received: true })

  let failed = false

  try {
    // Attach the domain so downstream helpers can resolve tenant config.
    payload.__store_domain = domain
    await handleTopic(db, config, topic, payload)

    if (logRow) {
      await db
        .from('shopify_webhook_events')
        .update({ status: 'processed', duration_ms: Date.now() - started })
        .eq('id', logRow.id)
    }
  } catch (e: any) {
    console.error('[shopify-webhook]', topic, e)
    failed = true
    if (logRow) {
      await db
        .from('shopify_webhook_events')
        .update({ status: 'failed', error: String(e?.message ?? e), duration_ms: Date.now() - started })
        .eq('id', logRow.id)
    }
  }

  // A SAVE failure returns 500 on purpose, so Shopify retries and the capture
  // is not lost — every write on this path is an idempotent upsert, so a retry
  // is free. Anything else (unknown shop, ignored topic) is a 200: retrying
  // would never change the outcome and repeated failures make Shopify disable
  // the subscription outright.
  if (failed) {
    return NextResponse.json({ received: false, retry: true }, { status: 500 })
  }
  return NextResponse.json({ received: true })
}

async function handleTopic(db: any, config: any, topic: string, payload: any) {
  const userId = config.user_id

  switch (topic) {
    /* ------------------------------ orders ----------------------------- */
    case 'orders/create': {
      const order = await upsertOrderFromWebhook(db, userId, payload, 'webhook')
      if (!order) return

      await logActivity(db, userId, {
        kind: 'order',
        title: `New order ${order.order_number ?? ''}`.trim(),
        detail: order.customer_name ?? undefined,
        contactId: order.contact_id ?? undefined,
        amount: Number(order.total_price ?? 0),
      })

      // ONLY live webhook orders may start a COD conversation.
      if (order.is_cod) await startCodConfirmation(db, userId, order)

      // A completed order closes any recovery sequence for that customer.
      await closeRecoveriesForOrder(db, userId, payload, order)
      return
    }

    case 'orders/updated':
    case 'orders/cancelled': {
      const order = await upsertOrderFromWebhook(db, userId, payload, 'webhook')
      if (order?.contact_id) await refreshContactRollups(db, userId, order.contact_id)
      await closeRecoveriesForOrder(db, userId, payload, order)
      return
    }

    /* ---------------------------- checkouts ---------------------------- */
    case 'checkouts/create':
    case 'checkouts/update': {
      const checkout = await upsertCheckoutFromWebhook(db, userId, payload, 'webhook')
      if (checkout) await ensureCheckoutRecovery(db, userId, checkout)
      return
    }

    /* -------------------------- fulfillments --------------------------- */
    case 'fulfillments/create':
    case 'fulfillments/update': {
      await db.from('shopify_fulfillments').upsert(
        {
          user_id: userId,
          shopify_fulfillment_id: String(payload.id),
          shopify_order_id: payload.order_id != null ? String(payload.order_id) : null,
          status: payload.status ?? null,
          shipment_status: payload.shipment_status ?? null,
          tracking_company: payload.tracking_company ?? null,
          tracking_number: payload.tracking_number ?? null,
          tracking_url: payload.tracking_url ?? payload.tracking_urls?.[0] ?? null,
          source: 'webhook',
          shopify_created_at: payload.created_at ?? null,
        },
        { onConflict: 'user_id,shopify_fulfillment_id' }
      )
      return
    }

    /* ---------------------------- B2B accounts ------------------------- */
    case 'company_contacts/create': {
      await handleCompanyContact(db, userId, payload)
      return
    }
    case 'company_contact_roles/assign': {
      await handleCompanyApproved(db, userId, payload)
      return
    }

    /* --------------------------- app lifecycle ------------------------- */
    case 'app/uninstalled': {
      await db
        .from('shopify_config')
        .update({
          connection_status: 'disconnected',
          connection_error: 'The app was uninstalled from Shopify',
          webhooks_registered: false,
          access_token: null,
          refresh_token: null,
        })
        .eq('user_id', userId)

      await notify(db, userId, 'error', 'Shopify app was uninstalled — reconnect to resume syncing', '/integrations')
      return
    }

    /* -------------------------- GDPR compliance ------------------------ */
    // Set in shopify.app.toml, not registered through the Admin
    // API — see COMPLIANCE_TOPICS in lib/shopify/webhooks.ts.

    case 'shop/redact': {
      // Drop the mirrored commerce data for this store.
      await db.from('shopify_orders').delete().eq('user_id', userId)
      await db.from('shopify_checkouts').delete().eq('user_id', userId)
      await db.from('shopify_products').delete().eq('user_id', userId)
      return
    }

    case 'customers/redact': {
      // One customer, not the whole store. Resolve which contact they are the
      // same way everything else does — Shopify id, then exact digits or the
      // last 8 — so a redaction cannot miss a thread the app itself unified.
      const shopifyId = payload?.customer?.id != null ? String(payload.customer.id) : null
      const phone = sanitizePhone(payload?.customer?.phone ?? '')
      const email = (payload?.customer?.email ?? '').trim().toLowerCase()

      const ids = new Set<string>()

      if (shopifyId) {
        const { data } = await db
          .from('contacts')
          .select('id')
          .eq('user_id', userId)
          .eq('shopify_customer_id', shopifyId)
        for (const c of data ?? []) ids.add(c.id)
      }

      if (phone) {
        const { data } = await db
          .from('contacts')
          .select('id, phone')
          .eq('user_id', userId)
          .ilike('phone', `%${phone.slice(-8)}`)
        for (const c of data ?? []) if (phonesMatch(c.phone, phone)) ids.add(c.id)
      }

      if (email) {
        const { data } = await db.from('contacts').select('id').eq('user_id', userId).ilike('email', email)
        for (const c of data ?? []) ids.add(c.id)
      }

      if (!ids.size) return
      const list = [...ids]

      // shopify_orders/checkouts reference contacts with ON DELETE SET NULL,
      // so deleting the contact would orphan them rather than remove them.
      // They carry customer_name/email/phone, so they must go explicitly.
      await db.from('shopify_orders').delete().eq('user_id', userId).in('contact_id', list)
      await db.from('shopify_checkouts').delete().eq('user_id', userId).in('contact_id', list)

      await removeFilesOf(db, list)

      // A B2B lead outlives its contact (it only loses the link), so what it
      // says about the person has to go here. The bare Meta lead ID stays.
      const { data: leads } = await db.from('b2b_leads').select('id, deal_id, contact_id').eq('user_id', userId).in('contact_id', list)
      for (const contactId of new Set<string>((leads ?? []).map((l: any) => l.contact_id))) {
        const own = leads!.filter((l: any) => l.contact_id === contactId)
        for (const l of own) await cancelJobs(db, l.id, 'personal data erased')
        await forgetLead(db, userId, contactId, own)
      }
      await db.from('b2b_leads').update({ closed_at: new Date().toISOString() }).eq('user_id', userId).in('contact_id', list).is('closed_at', null)

      // Conversations, messages and the rest cascade from the contact.
      await db.from('contacts').delete().eq('user_id', userId).in('id', list)
      return
    }

    case 'customers/data_request': {
      // Nothing is returned over this channel — Shopify requires the app to
      // hand the data to the store owner directly, within 30 days. Surface it
      // so the merchant knows a request is outstanding; the payload itself is
      // already stored on the shopify_webhook_events row.
      await notify(
        db,
        userId,
        'info',
        `A customer requested their data (${payload?.customer?.email ?? payload?.customer?.id ?? 'unknown'}). ` +
          'You have 30 days to send it to them.',
        '/integrations'
      )
      return
    }

    default:
      return
  }
}

/**
 * When a customer completes an order, stop any recovery sequence for them
 * and mark the originating checkout recovered. This is the guard that stops
 * a paying customer receiving "you left something behind".
 */
async function closeRecoveriesForOrder(db: any, userId: string, payload: any, order: any) {
  const checkoutId = payload.checkout_id != null ? String(payload.checkout_id) : null
  const checkoutToken = payload.checkout_token ?? null

  if (checkoutId || checkoutToken) {
    let query = db.from('shopify_checkouts').update({
      completed_at: payload.created_at ?? new Date().toISOString(),
      recovered: true,
      recovered_order_id: String(payload.id),
    })
    query = checkoutId
      ? query.eq('user_id', userId).eq('shopify_checkout_id', checkoutId)
      : query.eq('user_id', userId).eq('token', checkoutToken)
    await query

    await db
      .from('checkout_recoveries')
      .update({ status: 'completed_order' })
      .eq('user_id', userId)
      .eq('shopify_checkout_id', checkoutId ?? '')
      .eq('status', 'active')
  }

  // Belt and braces: close any other active sequence for the same contact.
  if (order?.contact_id) {
    await db
      .from('checkout_recoveries')
      .update({ status: 'completed_order' })
      .eq('user_id', userId)
      .eq('contact_id', order.contact_id)
      .eq('status', 'active')
  }

  // Last resort, by PHONE: draft/manual/POS orders can carry no
  // checkout_id/token AND no matchable contact — without this, the person
  // who just paid keeps getting "you left something behind".
  const orderPhone = extractShopifyPhone(payload)
  if (orderPhone) {
    const { data: actives } = await db
      .from('checkout_recoveries')
      .select('id, phone')
      .eq('user_id', userId)
      .eq('status', 'active')
      .limit(500)
    const hits = (actives ?? []).filter((r: any) => phonesMatch(r.phone, orderPhone))
    for (const r of hits) {
      await db.from('checkout_recoveries').update({ status: 'completed_order' }).eq('id', r.id)
    }
  }
}
