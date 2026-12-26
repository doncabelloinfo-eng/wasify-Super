import { withAuth } from '@/lib/api'
import { siteUrlStatus } from '@/lib/site-url'
import { SHOPIFY_API_VERSION, SHOPIFY_SCOPES } from '@/lib/shopify/admin'
import { appForScreen } from '@/lib/shopify/app'
import { serverRegion } from '@/lib/shopify/check'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Everything the Integrations screen renders, in one call. */
export async function GET() {
  return withAuth(async ({ supabase }) => {
    const [shopify, waEvents, shopEvents, apiKeys, templates] = await Promise.all([
      supabase.from('shopify_config').select('*').maybeSingle(),
      supabase
        .from('whatsapp_webhook_events')
        .select('id, event_type, status, error, duration_ms, created_at')
        .order('created_at', { ascending: false })
        .limit(25),
      supabase
        .from('shopify_webhook_events')
        .select('id, topic, status, error, duration_ms, created_at')
        .order('created_at', { ascending: false })
        .limit(25),
      supabase
        .from('api_keys')
        .select('id, name, key_prefix, scopes, last_used_at, revoked_at, created_at')
        .order('created_at', { ascending: false }),
      supabase.from('message_templates').select('name, language').eq('status', 'APPROVED').limit(50),
    ])

    const sh = shopify.data
    const site = siteUrlStatus()

    // Secrets never leave the server — only their presence is reported.
    const {
      access_token: _token, refresh_token: _refresh, client_id: _id, client_secret: _secret,
      pending_client_id: _nextId, pending_client_secret: _nextSecret, ...shSafe
    } = (sh ?? {}) as any

    return {
      shopify: sh ? { ...shSafe, has_token: !!sh.access_token } : null,
      // What goes into the app version in Shopify's Dev Dashboard.
      shopifyApp: {
        ...appForScreen(sh),
        app_url: site.ok ? `${site.url}/api/shopify/install` : null,
        redirect_url: site.ok ? `${site.url}/api/shopify/callback` : null,
        scopes: SHOPIFY_SCOPES.join(','),
        api_version: SHOPIFY_API_VERSION,
        aws_region: serverRegion()?.aws ?? null,
      },
      events: [
        ...(waEvents.data ?? []).map((e: any) => ({ ...e, source: 'WhatsApp', topic: e.event_type })),
        ...(shopEvents.data ?? []).map((e: any) => ({ ...e, source: 'Shopify' })),
      ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
      apiKeys: apiKeys.data ?? [],
      approvedTemplates: templates.data ?? [],
      siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null,
      // The screen prints callback URLs built from siteUrl and offers a
      // "Connect Shopify" button that depends on it. If it is unset or still
      // the example placeholder, say so here rather than letting the merchant
      // discover it on Shopify's error page.
      siteUrlError: site.message,
    }
  })
}
