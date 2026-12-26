import { decrypt, encrypt } from '@/lib/crypto'
import { createServiceClient } from '@/lib/supabase/server'
import { notify } from '@/lib/contacts'
import { connectedApp } from './app'

/**
 * Admin API version. The "Webhooks API version" of the released app version
 * should be the SAME value, so a payload never arrives in a shape the parsers
 * were not written against.
 */
export const SHOPIFY_API_VERSION = '2026-04'

/**
 * Every permission the app asks for, and what stops working without it. The
 * same list goes into the app version in the Dev Dashboard (the Integrations
 * screen has a copy button), because that version decides what is granted.
 *
 * checkouts/* webhooks and abandonedCheckouts hang on read_orders, companies
 * and customers on write_customers, price lists on read_products.
 */
export const SCOPE_REASONS = {
  read_customers: 'reading the name, email and phone of a customer',
  write_customers: 'creating the wholesale company and customer of a lead',
  read_orders: 'orders, carts and their webhooks',
  write_orders: 'the tags on cash-on-delivery orders',
  read_fulfillments: 'news about parcels',
  read_products: 'products and the wholesale price list',
  read_discounts: 'reading discounts',
  write_discounts: 'single-use discount codes',
  read_metaobjects: 'the check whether a zone already has a point of sale',
} as const

export const SHOPIFY_SCOPES = Object.keys(SCOPE_REASONS) as Array<keyof typeof SCOPE_REASONS>

/** What was not granted. Shopify reports only write_x when both x scopes were given. */
export function missingScopes(granted: string | null | undefined): Array<keyof typeof SCOPE_REASONS> {
  const have = new Set((granted ?? '').split(',').map((x) => x.trim()).filter(Boolean))
  return SHOPIFY_SCOPES.filter((s) => !have.has(s) && !have.has(s.replace(/^read_/, 'write_')))
}

export type ShopifyConfig = {
  id: string
  user_id: string
  store_domain: string
  store_name: string | null
  access_token: string | null
  refresh_token: string | null
  token_expires_at: string | null
  refresh_token_expires_at?: string | null
  scopes: string | null
  webhooks_registered: boolean | null
  connection_status: string | null
  /**
   * shopify_config also carries every `cod_*` and `recovery_*` feature column
   * (see supabase/schema.sql §12). They are read by the COD and recovery
   * engines and are too numerous — and too likely to grow — to restate here.
   */
  [featureColumn: string]: any
}

/** The columns one token answer of Shopify fills. */
export function tokenColumns(json: ShopifyTokenAnswer) {
  const at = (seconds?: number) => (seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null)
  return {
    access_token: encrypt(json.access_token),
    refresh_token: json.refresh_token ? encrypt(json.refresh_token) : null,
    token_expires_at: at(json.expires_in),
    // Left out when Shopify sends none, so a database without the column still saves the rest.
    ...(json.refresh_token_expires_in ? { refresh_token_expires_at: at(json.refresh_token_expires_in) } : {}),
  }
}

export type ShopifyTokenAnswer = {
  access_token: string
  scope?: string
  expires_in?: number
  refresh_token?: string
  refresh_token_expires_in?: number
}

/** Ask Shopify for a token: with the code of an approval, or with a refresh token. */
export async function requestToken(
  domain: string,
  app: { clientId: string; clientSecret: string },
  grant: { code: string } | { refresh_token: string }
): Promise<{ ok: true; json: ShopifyTokenAnswer } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: app.clientId,
        client_secret: app.clientSecret,
        // Apps made since December 2026 only get tokens that run out after an
        // hour; older apps may use them too, so there is one way for all.
        ...('code' in grant ? { code: grant.code, expiring: 1 } : { grant_type: 'refresh_token', refresh_token: grant.refresh_token }),
      }),
      cache: 'no-store',
    })
    const json = await res.json().catch(() => null)
    if (!res.ok || !json?.access_token) return { ok: false, status: res.status, error: String(json?.error ?? `HTTP ${res.status}`) }
    return { ok: true, json }
  } catch (e: any) {
    return { ok: false, status: 0, error: String(e?.message ?? e) }
  }
}

export const RECONNECT = 'Shopify no longer accepts the saved connection. Press Connect on the Integrations screen once more.'

/**
 * Return a usable access token for a store, refreshing one that runs out in
 * the next five minutes.
 */
export async function getValidToken(config: ShopifyConfig): Promise<string | null> {
  if (!config.access_token) return null

  let token: string
  let refresh: string | null = null
  try {
    token = decrypt(config.access_token)
    if (config.refresh_token) refresh = decrypt(config.refresh_token)
  } catch {
    return null
  }

  const expiresAt = config.token_expires_at ? new Date(config.token_expires_at).getTime() : 0
  if (!expiresAt || !refresh || expiresAt - Date.now() >= 5 * 60 * 1000) return token
  const still = expiresAt > Date.now() ? token : null

  const app = connectedApp(config)
  if (!app) return still
  const answer = await requestToken(config.store_domain, app, { refresh_token: refresh })
  const db = createServiceClient()

  if (!answer.ok) {
    if (answer.error !== 'invalid_grant') return still ?? token // Shopify had a bad moment; the call itself will tell
    // Another request may have refreshed it a moment ago: then its token counts.
    const { data: now } = await db.from('shopify_config').select('*').eq('id', config.id).maybeSingle()
    if (now?.refresh_token && now.refresh_token !== config.refresh_token) {
      try {
        return decrypt(now.access_token)
      } catch {
        return still
      }
    }
    if (still) return still
    const { data: closed } = await db.from('shopify_config')
      .update({ access_token: null, refresh_token: null, token_expires_at: null, connection_status: 'error', connection_error: RECONNECT, webhooks_registered: false })
      .eq('id', config.id).eq('refresh_token', config.refresh_token).select('id')
    if (closed?.length) await notify(db, config.user_id, 'error', RECONNECT, '/integrations')
    return null
  }

  // Two requests may refresh at the same time. Both new tokens work; only the
  // first one is kept, so the saved pair always belongs together.
  const { error } = await db.from('shopify_config').update(tokenColumns(answer.json)).eq('id', config.id).eq('refresh_token', config.refresh_token)
  if (error) console.error('[shopify] refreshed token not saved', error.message)
  return answer.json.access_token
}

/** The connection with a token that works, or null. */
export async function withToken<T extends ShopifyConfig>(row: T | null): Promise<(T & { token: string }) | null> {
  if (!row) return null
  const token = await getValidToken(row)
  return token ? { ...row, token } : null
}

export async function getShopifyConfig(
  userId: string
): Promise<(ShopifyConfig & { token: string }) | null> {
  const db = createServiceClient()
  const { data } = await db.from('shopify_config').select('*').eq('user_id', userId).maybeSingle()
  return withToken(data as ShopifyConfig | null)
}

export async function configByStoreDomain(
  domain: string
): Promise<(ShopifyConfig & { token: string }) | null> {
  const db = createServiceClient()
  const { data } = await db.from('shopify_config').select('*').eq('store_domain', domain).maybeSingle()
  return withToken(data as ShopifyConfig | null)
}

/* ------------------------------------------------------------------ */
/* REST + GraphQL helpers                                              */
/* ------------------------------------------------------------------ */

export type AdminResult<T> = { ok: true; data: T; link?: string | null } | { ok: false; error: string; status?: number }

export async function adminRest<T = any>(
  domain: string,
  token: string,
  path: string,
  init: RequestInit & { query?: Record<string, string | number | undefined> } = {}
): Promise<AdminResult<T>> {
  const { query, ...rest } = init
  const url = new URL(
    path.startsWith('http') ? path : `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/${path.replace(/^\//, '')}`
  )
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v))

  try {
    const res = await fetch(url.toString(), {
      ...rest,
      headers: {
        'X-Shopify-Access-Token': token,
        'Content-Type': 'application/json',
        ...(rest.headers || {}),
      },
      cache: 'no-store',
    })
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (!res.ok) {
      return { ok: false, error: json?.errors ? JSON.stringify(json.errors) : `Shopify returned ${res.status}` }
    }
    return { ok: true, data: json as T, link: res.headers.get('link') }
  } catch (e: any) {
    return { ok: false, error: `Shopify request failed: ${e?.message ?? e}` }
  }
}

export async function adminGraphql<T = any>(
  domain: string,
  token: string,
  query: string,
  variables?: Record<string, unknown>
): Promise<AdminResult<T>> {
  try {
    const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      cache: 'no-store',
    })
    // A refusal (403 of a network policy, 402 of a frozen store) is not always JSON.
    const json = await res.json().catch(() => null)
    if (!res.ok || !json || json.errors) {
      return { ok: false, error: JSON.stringify(json?.errors ?? `HTTP ${res.status}`), status: res.status }
    }
    return { ok: true, data: json.data as T }
  } catch (e: any) {
    return { ok: false, error: `Shopify GraphQL failed: ${e?.message ?? e}` }
  }
}

/** Follow REST `Link: <…>; rel="next"` pagination. */
export function nextPageUrl(link: string | null | undefined): string | null {
  if (!link) return null
  const m = link.split(',').find((p) => p.includes('rel="next"'))
  if (!m) return null
  const url = m.match(/<([^>]+)>/)
  return url ? url[1] : null
}

/** `12345` → `gid://shopify/Order/12345`, passing an existing gid through. */
export function orderGid(orderId: string | number): string {
  const id = String(orderId)
  return id.startsWith('gid://') ? id : `gid://shopify/Order/${id}`
}

/**
 * Tag an order — the COD flow reflects confirmation state in Shopify with it.
 *
 * GraphQL, because REST is closed to apps created after 1 April 2025 and a
 * REST failure here is invisible: the WhatsApp side of COD keeps working
 * while the merchant's Shopify admin never shows "COD Confirmed".
 */
export async function setOrderTags(domain: string, token: string, orderId: string | number, tags: string[]) {
  const current = await getOrderTags(domain, token, orderId)
  const wanted = new Set(tags.map((t) => t.trim()).filter(Boolean))
  const remove = current.filter((t) => !wanted.has(t))
  const add = [...wanted].filter((t) => !current.includes(t))

  if (remove.length) {
    const res = await adminGraphql(
      domain,
      token,
      `mutation Remove($id: ID!, $tags: [String!]!) {
        tagsRemove(id: $id, tags: $tags) { userErrors { message } }
      }`,
      { id: orderGid(orderId), tags: remove }
    )
    if (!res.ok) return res
  }

  if (!add.length) return { ok: true as const, data: null }

  return adminGraphql(
    domain,
    token,
    `mutation Add($id: ID!, $tags: [String!]!) {
      tagsAdd(id: $id, tags: $tags) { userErrors { message } }
    }`,
    { id: orderGid(orderId), tags: add }
  )
}

export async function getOrderTags(domain: string, token: string, orderId: string | number): Promise<string[]> {
  const res = await adminGraphql<{ order: { tags: string[] } | null }>(
    domain,
    token,
    `query Tags($id: ID!) { order(id: $id) { tags } }`,
    { id: orderGid(orderId) }
  )
  if (!res.ok || !res.data.order) return []
  return (res.data.order.tags ?? []).map((t) => String(t).trim()).filter(Boolean)
}

/** Replace any tag from `remove` with `add`, preserving everything else. */
export async function retagOrder(
  domain: string,
  token: string,
  orderId: string | number,
  remove: string[],
  add: string[]
) {
  const current = await getOrderTags(domain, token, orderId)
  const lowerRemove = remove.map((t) => t.toLowerCase())
  const kept = current.filter((t) => !lowerRemove.includes(t.toLowerCase()))
  const next = [...new Set([...kept, ...add])]
  return setOrderTags(domain, token, orderId, next)
}
