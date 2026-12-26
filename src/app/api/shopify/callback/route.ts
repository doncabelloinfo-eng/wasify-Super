import { NextResponse, after } from 'next/server'
import { cookies } from 'next/headers'
import { createServiceClient } from '@/lib/supabase/server'
import { safeEqual } from '@/lib/crypto'
import { isMissingColumn } from '@/lib/checks'
import { adminGraphql, requestToken, SHOPIFY_SCOPES, tokenColumns } from '@/lib/shopify/admin'
import { appToConnect, validQueryHmac } from '@/lib/shopify/app'
import { shopifyRefusal } from '@/lib/shopify/check'
import { syncProducts } from '@/lib/shopify/sync'
import { normalizeShopDomain } from '../connect/route'
import { registerShopifyWebhooks } from '@/lib/shopify/webhooks'
import { canPersistTokens } from '@/lib/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * OAuth callback. Order matters:
 *   1. state cookie (CSRF)
 *   2. HMAC over the query string (proves Shopify sent it)
 *   3. token exchange
 *   4. live shop query (proves the token actually works)
 *   5. persist encrypted + register webhooks
 *   6. fetch the products, after the person is already back on the screen
 */
export async function GET(request: Request) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin
  const fail = (reason: string) =>
    NextResponse.redirect(`${siteUrl}/integrations?shopify_error=${encodeURIComponent(reason)}`)

  try {
    return await handle(request, siteUrl, fail)
  } catch (e: any) {
    // Anything unhandled here used to surface as a bare "HTTP ERROR 500" on
    // Shopify's return trip, with no clue which step died. Every failure must
    // land back on Integrations with a reason attached.
    console.error('[shopify-callback] unhandled', e)
    return fail(`Unexpected error: ${e?.message ?? e}`)
  }
}

async function handle(request: Request, siteUrl: string, fail: (reason: string) => NextResponse) {
  const url = new URL(request.url)
  const shop = normalizeShopDomain(url.searchParams.get('shop') ?? '')
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const hmac = url.searchParams.get('hmac')

  if (!shop || !code || !state || !hmac) return fail('Missing OAuth parameters')

  const jar = await cookies()
  const expectedState = jar.get('shopify_oauth_state')?.value
  const userId = jar.get('shopify_oauth_user')?.value

  if (!expectedState || !safeEqual(state, expectedState)) return fail('Invalid state — please retry')
  if (!userId) return fail('Session expired — sign in and retry')

  /* --------------------- can we even store the result? ---------------- */
  // Deliberately before the exchange: `code` is single-use, so discovering a
  // missing ENCRYPTION_KEY *after* spending it would force a pointless retry.
  const persist = canPersistTokens()
  if (!persist.ok) return fail(persist.message)

  /* ---------------------------- HMAC check ---------------------------- */
  const db = createServiceClient()
  const { data: row } = await db.from('shopify_config').select('*').eq('user_id', userId).maybeSingle()
  const app = appToConnect(row)
  if (!app) return fail('The Client ID and Client secret of the Shopify app are not saved')
  if (!validQueryHmac(url.searchParams, app.clientSecret)) {
    return fail('The saved Client secret does not belong to this app. Copy it again from Dev Dashboard > your app > Settings > Credentials, save it and press Connect.')
  }

  /* -------------------------- token exchange -------------------------- */
  const answer = await requestToken(shop, app, { code })
  if (!answer.ok) return fail(`Shopify did not hand over the connection (${answer.error}). Press Connect once more.`)
  const tokenJson = answer.json

  /* ----------------------- validate against Shopify ------------------- */
  const shopInfo = await adminGraphql<{ shop: { name: string; id: string; currencyCode: string; ianaTimezone: string } }>(
    shop,
    tokenJson.access_token,
    `{ shop { name id currencyCode ianaTimezone } }`
  )

  if (!shopInfo.ok) {
    const why = shopifyRefusal(shopInfo)
    return fail(`Shopify approved the app, but the store cannot be read. ${why.detail} ${why.fix}`)
  }

  /* ------------------------------ persist ----------------------------- */
  // store_domain is UNIQUE: refuse to steal a store already bound elsewhere.
  const { data: owner } = await db
    .from('shopify_config')
    .select('user_id')
    .eq('store_domain', shop)
    .maybeSingle()

  if (owner && owner.user_id !== userId) {
    return fail('That store is already connected to a different account')
  }

  const { refresh_token_expires_at, ...tokens } = tokenColumns(tokenJson)
  const save = (extra: Record<string, unknown>) => db.from('shopify_config').upsert(
    {
      ...extra,
      user_id: userId,
      store_domain: shop,
      store_name: shopInfo.data.shop.name,
      store_currency: shopInfo.data.shop.currencyCode,
      store_timezone: shopInfo.data.shop.ianaTimezone,
      ...tokens,
      scopes: tokenJson.scope ?? SHOPIFY_SCOPES.join(','),
      connection_status: 'connected',
      connection_error: null,
    },
    { onConflict: 'user_id' }
  )

  // Now the new app is the connected one, and its keys stop waiting.
  let { error } = await save({
    refresh_token_expires_at: refresh_token_expires_at ?? null,
    ...(app.source === 'pending'
      ? { client_id: row.pending_client_id, client_secret: row.pending_client_secret, pending_client_id: null, pending_client_secret: null }
      : {}),
  })
  // A database without those columns can only have the app of the environment.
  if (isMissingColumn(error)) ({ error } = await save({}))

  if (error) return fail(`Could not save the connection: ${error.message}`)

  /* --------------------------- webhooks ------------------------------- */
  // A partial failure is not a failed connection: the topics that registered
  // work immediately. Record which ones did not, and name them.
  try {
    const { results, failed } = await registerShopifyWebhooks(shop, tokenJson.access_token, siteUrl)
    await db
      .from('shopify_config')
      .update({
        webhooks_registered: failed.length === 0,
        webhooks_registered_at: new Date().toISOString(),
        connection_error: failed.length
          ? `${results.length - failed.length} of ${results.length} webhooks registered. Failed: ` +
            failed.map((f) => `${f.topic} (${f.error})`).join(', ')
          : null,
      })
      .eq('user_id', userId)
  } catch (e: any) {
    // Connection still counts as successful — the Integrations page shows a retry.
    await db
      .from('shopify_config')
      .update({ webhooks_registered: false, connection_error: `Webhook registration failed: ${e?.message ?? e}` })
      .eq('user_id', userId)
  }

  after(async () => {
    const { data: config } = await db.from('shopify_config').select('*').eq('user_id', userId).maybeSingle()
    if (config) await syncProducts(db, { ...config, token: tokenJson.access_token }, { budgetMs: 40_000 })
  })

  jar.delete('shopify_oauth_state')
  jar.delete('shopify_oauth_user')

  return NextResponse.redirect(`${siteUrl}/integrations?shopify=connected`)
}
