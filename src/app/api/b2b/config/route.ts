import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { encrypt, randomToken } from '@/lib/crypto'
import { canPersistTokens } from '@/lib/config'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { graphFetch } from '@/lib/whatsapp/graph'
import { agentConfigured, agentModel } from '@/lib/ai/agent'
import { templateDrafts } from '@/lib/b2b/facts'
import { sanitizePhone, isValidPhone } from '@/lib/phone'
import { siteUrl } from '@/lib/site-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SECRETS = ['page_access_token', 'capi_access_token'] as const
const SWITCHES = ['intake_enabled', 'first_message_enabled', 'followups_enabled', 'shopify_sync_enabled', 'capi_enabled'] as const
const TEXTS = ['page_id', 'dataset_id', 'price_list_id'] as const

/** Everything the setup screen shows. Tokens never leave the server. */
async function view(supabase: any, userId: string) {
  const config = await getB2bConfig(supabase, userId)
  const names = templateDrafts().map((t) => t.name)
  const [templates, products, shopify] = await Promise.all([
    supabase.from('message_templates').select('name, status').in('name', names),
    supabase.from('b2b_products').select('synced_at', { count: 'exact' }).order('synced_at', { ascending: false }).limit(1),
    supabase.from('shopify_config').select('connection_status, consumer_import_enabled').eq('user_id', userId).maybeSingle(),
  ])
  const status = new Map((templates.data ?? []).map((t: any) => [t.name, t.status]))
  const { page_access_token, capi_access_token, verify_token, ...open } = config
  return {
    config: {
      ...open,
      has_page_token: !!page_access_token,
      has_capi_token: !!capi_access_token,
      // Not a secret worth hiding: it only proves to Meta that this URL is ours.
      verify_token: secretOf(verify_token),
    },
    webhook_url: `${siteUrl() ?? ''}/api/meta/webhook`,
    templates: names.map((name) => ({ name, status: status.get(name) ?? 'MISSING' })),
    products: { count: products.count ?? 0, synced_at: products.data?.[0]?.synced_at ?? null },
    shopify: { connected: shopify.data?.connection_status === 'connected', consumer_import: shopify.data?.consumer_import_enabled ?? true },
    ai: { key: agentConfigured(), model: agentModel() },
  }
}

export async function GET() {
  return withAuth(({ supabase, userId }) => view(supabase, userId))
}

export async function PATCH(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<any>(request)
    const current = await getB2bConfig(supabase, userId)
    const patch: Record<string, unknown> = {}

    for (const k of TEXTS) if (k in body) patch[k] = String(body[k] ?? '').trim() || null
    for (const k of SWITCHES) if (k in body) patch[k] = !!body[k]
    if ('alert_phone' in body) {
      const phone = sanitizePhone(body.alert_phone)
      if (phone && !isValidPhone(phone)) badRequest('Enter the alert number with its country code, e.g. +34 600 123 456')
      patch.alert_phone = phone || null
    }
    for (const k of SECRETS) {
      if (!body[k]) continue
      const storage = canPersistTokens()
      if (!storage.ok) badRequest(storage.message)
      patch[k] = encrypt(String(body[k]).trim())
    }
    if ('retention_mode' in body) {
      if (!['off', 'report', 'delete'].includes(body.retention_mode)) badRequest('Unknown cleanup mode')
      // Deleting starts only from a report somebody has actually looked at.
      if (body.retention_mode === 'delete' && !current.retention_report) badRequest('Run the cleanup report first, then switch deleting on')
      patch.retention_mode = body.retention_mode
    }
    if ('retention_days' in body) {
      const days = Number(body.retention_days)
      if (!Number.isInteger(days) || days < 30 || days > 3650) badRequest('Keep data for at least 30 days')
      patch.retention_days = days
    }

    const next = { ...current, ...patch }
    if (patch.intake_enabled && (!next.page_id || !next.page_access_token)) badRequest('Save the Page ID and its access token first')
    if (patch.capi_enabled && (!next.dataset_id || !next.capi_access_token)) badRequest('Save the dataset ID and its access token first')
    if (!current.verify_token) patch.verify_token = encrypt(randomToken(16))

    const { error } = await supabase.from('b2b_config').upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' })
    if (error) badRequest(error.code === '23505' ? 'That Page is already connected to another account' : error.message)
    return view(supabase, userId)
  })
}

/** Check the Page token and subscribe the Page to new leads. */
export async function POST() {
  return withAuth(async ({ supabase, userId }) => {
    const config = await getB2bConfig(supabase, userId)
    const token = secretOf(config.page_access_token)
    if (!config.page_id || !token) badRequest('Save the Page ID and its access token first')

    const page = await graphFetch<{ id: string; name: string }>(config.page_id!, token!, { query: { fields: 'id,name' } })
    if (!page.ok) badRequest(`Meta refused the Page: ${page.error.message}`)
    const forms = await graphFetch<{ data: Array<{ id: string; name: string; status: string }> }>(`${config.page_id}/leadgen_forms`, token!, {
      query: { fields: 'id,name,status', limit: '50' },
    })
    if (!forms.ok) badRequest(`The token opens the Page but cannot read its forms: ${forms.error.message}`)
    const subscribed = await graphFetch(`${config.page_id}/subscribed_apps`, token!, { method: 'POST', query: { subscribed_fields: 'leadgen' } })

    await supabase.from('b2b_config').update({ page_name: page.data.name, last_error: null }).eq('user_id', userId)
    return {
      page: page.data.name,
      forms: forms.data.data.map((f) => ({ name: f.name, status: f.status })),
      // Without this the 15-minute check still brings every lead in, later.
      subscribed: subscribed.ok,
      ...(subscribed.ok ? {} : { warning: subscribed.error.message }),
    }
  })
}
