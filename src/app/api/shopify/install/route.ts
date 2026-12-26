import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { adminGraphql, missingScopes, withToken } from '@/lib/shopify/admin'
import { appToConnect, validQueryHmac } from '@/lib/shopify/app'
import { siteUrlStatus } from '@/lib/site-url'
import { normalizeShopDomain } from '../connect/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** How old a link of Shopify may be. Signing in on the way takes a moment. */
const MAX_AGE_SECONDS = 3600

/**
 * The App URL. Shopify opens it after the install link was used, and each time
 * somebody opens the app from the Shopify admin.
 *
 * Not signed in: sign in first, then come back with the same signed link.
 * Already connected: just open Leadnest. Otherwise: straight on to the approval.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const site = siteUrlStatus()
  const siteUrl = site.ok ? site.url : url.origin
  const fail = (reason: string) => NextResponse.redirect(`${siteUrl}/integrations?shopify_error=${encodeURIComponent(reason)}`)

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.redirect(`${siteUrl}/login?next=${encodeURIComponent(`/api/shopify/install${url.search}`)}`)

  const shop = normalizeShopDomain(url.searchParams.get('shop') ?? '')
  // Opened by hand, without Shopify: there is nothing to continue.
  if (!shop || !url.searchParams.get('hmac')) return NextResponse.redirect(`${siteUrl}/integrations`)

  const { data: row } = await createServiceClient().from('shopify_config').select('*').eq('user_id', user.id).maybeSingle()
  const app = appToConnect(row)
  if (!app) return fail('The app is installed. Now save its Client ID and Client secret here and press Connect.')

  if (!validQueryHmac(url.searchParams, app.clientSecret)) {
    return fail('Shopify opened this page with the signature of another app. Check that the Client ID and Client secret saved here belong to the app you installed, then press Connect.')
  }
  const age = Math.abs(Date.now() / 1000 - Number(url.searchParams.get('timestamp') ?? 0))
  if (!(age < MAX_AGE_SECONDS)) return fail('That link from Shopify is too old. Press Connect to go on.')

  // Asked at Shopify, not only here: after a reinstall the saved token is dead.
  const config = app.source !== 'pending' && row?.store_domain === shop && !missingScopes(row.scopes).length ? await withToken(row) : null
  const connected = config && (await adminGraphql(shop, config.token, '{ shop { id } }')).ok
  return NextResponse.redirect(connected ? `${siteUrl}/integrations` : `${siteUrl}/api/shopify/connect?shop=${shop}`)
}
