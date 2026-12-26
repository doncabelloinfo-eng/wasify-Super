import crypto from 'crypto'
import { decrypt, hmacBase64, safeEqual } from '@/lib/crypto'
import { verifyProxySignature } from '@/lib/flow/stock-alerts'

/**
 * Which Shopify app this account talks to Shopify with.
 *
 * Its Client ID and secret are saved on the Integrations screen, encrypted.
 * Without saved ones the environment variables count, so a store connected
 * before that screen existed keeps working.
 *
 * Newly pasted keys wait in `pending_*` until Shopify has accepted them. Until
 * then the connected app keeps answering webhooks and refreshing its token: a
 * token can only be refreshed by the app it was given to.
 */
export type ShopifyApp = { clientId: string; clientSecret: string; source: 'saved' | 'env' | 'pending' }

const open = (stored: unknown): string | null => {
  if (!stored) return null
  try {
    return decrypt(String(stored)) || null
  } catch {
    return null
  }
}

function envApp(): ShopifyApp | null {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim()
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim()
  return clientId && clientSecret ? { clientId, clientSecret, source: 'env' } : null
}

/** The app behind the current connection. */
export function connectedApp(row: any): ShopifyApp | null {
  const [clientId, clientSecret] = [open(row?.client_id), open(row?.client_secret)]
  return clientId && clientSecret ? { clientId, clientSecret, source: 'saved' } : envApp()
}

/** The app the next press on Connect uses. */
export function appToConnect(row: any): ShopifyApp | null {
  const [clientId, clientSecret] = [open(row?.pending_client_id), open(row?.pending_client_secret)]
  return clientId && clientSecret ? { clientId, clientSecret, source: 'pending' } : connectedApp(row)
}

/** Shopify's signature on the links it opens (install link, OAuth return). */
export function validQueryHmac(params: URLSearchParams, secret: string): boolean {
  const given = params.get('hmac') ?? ''
  const message = [...params.entries()]
    .filter(([k]) => k !== 'hmac' && k !== 'signature')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  return safeEqual(crypto.createHmac('sha256', secret).update(message).digest('hex'), given)
}

/**
 * Who signed a webhook: the connected app, an app this store used before
 * (still installed, still sending), or nobody we know.
 */
export function webhookSender(row: any, raw: string, signature: string): 'connected' | 'previous' | 'unknown' | 'unconfigured' {
  const app = connectedApp(row)
  if (!app) return 'unconfigured'
  if (safeEqual(hmacBase64(app.clientSecret, raw), signature)) return 'connected'
  const env = envApp()
  return app.source === 'saved' && env && safeEqual(hmacBase64(env.clientSecret, raw), signature) ? 'previous' : 'unknown'
}

/**
 * A request of the storefront (App Proxy), signed by the app the proxy is set
 * up on: SHOPIFY_PROXY_SECRET, the connected app, or the one of the environment.
 */
export async function verifyProxyRequest(db: any, params: URLSearchParams): Promise<'ok' | 'invalid' | 'unconfigured'> {
  const shop = params.get('shop')
  const { data: row } = shop ? await db.from('shopify_config').select('*').eq('store_domain', shop).maybeSingle() : { data: null }
  const secrets = [process.env.SHOPIFY_PROXY_SECRET, open(row?.client_secret), process.env.SHOPIFY_CLIENT_SECRET].filter((s): s is string => !!s)
  if (!secrets.length) return 'unconfigured'
  return secrets.some((s) => verifyProxySignature(params, s)) ? 'ok' : 'invalid'
}

/** What the browser may know about the app. The secret is never part of it. */
export function appForScreen(row: any) {
  const next = appToConnect(row)
  return {
    client_id: next?.clientId ?? null,
    source: next?.source ?? null,
    /** Saved, but Shopify has not accepted it yet. */
    waiting: next?.source === 'pending',
  }
}
