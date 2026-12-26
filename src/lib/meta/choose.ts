import { getB2bConfig } from '@/lib/b2b/config'
import { encrypt } from '@/lib/crypto'
import { siteUrl } from '@/lib/site-url'
import { fetchNumberLimit, fetchPhoneNumberInfo, graphFetch, subscribeWebhook } from '@/lib/whatsapp/graph'
import { appToken, type MetaApp } from './app'
import type { TokenInfo } from './token'

/**
 * Using a number, a Page or a dataset with the System User token.
 *
 * Each one is tried first and saved only when it works, so a wrong ID or a
 * token that cannot reach it never takes the place of a working connection.
 */
export type Choice = { ok: true; name: string; notes: string[]; elsewhere?: string } | { ok: false; error: string }
type Ctx = { db: any; userId: string; app: MetaApp; token: string; info: TokenInfo }

const taken = (error: any, what: string) => (error.code === '23505' ? `That ${what} is already connected to another account` : error.message)

/** Lead news of the whole app goes to one address. Never takes it from another system without being told to. */
async function pointPageNewsHere(app: MetaApp, verifyToken: string, replace: boolean): Promise<{ note?: string; elsewhere?: string }> {
  const asApp = appToken(app)
  const site = siteUrl()
  if (!asApp) return { note: 'Leads arrive with the 15-minute check until the App ID and App secret are saved.' }
  if (!site) return { note: 'Leads arrive with the 15-minute check: this app does not know its own address (NEXT_PUBLIC_SITE_URL).' }
  const callback = `${site}/api/meta/webhook`

  const now = await graphFetch<{ data: any[] }>(`${app.appId}/subscriptions`, asApp)
  const page = now.ok ? (now.data.data ?? []).find((s) => s.object === 'page') : null
  if (page?.callback_url && page.callback_url !== callback && !replace) {
    return { elsewhere: page.callback_url, note: `The Meta app sends Page news to another address (${page.callback_url}), so it was left alone. Leads still arrive with the 15-minute check.` }
  }
  const fields = [...new Set(['leadgen', ...(page?.fields ?? []).map((f: any) => (typeof f === 'string' ? f : f.name))])]
  const res = await graphFetch(`${app.appId}/subscriptions`, asApp, {
    method: 'POST', body: JSON.stringify({ object: 'page', callback_url: callback, verify_token: verifyToken, fields: fields.join(','), include_values: true }),
  })
  return res.ok ? {} : { note: `Meta did not accept the address for new leads (${res.error.message}). They still arrive with the 15-minute check.` }
}

export async function choosePage({ db, userId, app, token }: Ctx, pageId: string, verifyToken: string, replace = false): Promise<Choice> {
  const page = await graphFetch<{ id: string; name: string; access_token?: string }>(pageId, token, { query: { fields: 'id,name,access_token' } })
  if (!page.ok) return { ok: false, error: `The token cannot open this Page: ${page.error.message}` }
  if (!page.data.access_token) return { ok: false, error: 'The token can see this Page but not work for it. In Business settings > System users > Assign assets, give the System User full control of the Page.' }

  const pageToken = page.data.access_token
  const forms = await graphFetch<{ data: any[] }>(`${pageId}/leadgen_forms`, pageToken, { query: { fields: 'id,name', limit: '50' } })
  if (!forms.ok) return { ok: false, error: `The token opens the Page but cannot read its lead forms: ${forms.error.message}` }

  // A form belongs to its Page, so another Page starts without one.
  const before = await getB2bConfig(db, userId)
  const noForm = before.lead_form_id && before.page_id !== pageId ? { lead_form_id: null, lead_form_name: null, lead_form_boxes: [], intake_enabled: false } : {}
  const { error } = await db.from('b2b_config').upsert(
    { user_id: userId, page_id: pageId, page_name: page.data.name, page_access_token: encrypt(pageToken), last_error: null, ...noForm }, { onConflict: 'user_id' }
  )
  if (error) return { ok: false, error: taken(error, 'Page') }

  const notes = [forms.data.data?.length ? 'Now choose the lead form in Leads > Setup.' : 'The Page has no lead form yet.']
  const { note: held, elsewhere } = await pointPageNewsHere(app, verifyToken, replace)
  const news = held ? null : await graphFetch(`${pageId}/subscribed_apps`, pageToken, { method: 'POST', query: { subscribed_fields: 'leadgen' } })
  if (held) notes.push(held)
  else if (news && !news.ok) notes.push(`Meta did not switch on the live news for this Page (${news.error.message}). Leads still arrive with the 15-minute check.`)
  else notes.push('New leads arrive within seconds.')
  return { ok: true, name: page.data.name, notes, elsewhere }
}

export async function chooseNumber({ db, userId, token, info }: Ctx, phoneId: string, wabaId: string): Promise<Choice> {
  const lacking = ['whatsapp_business_messaging', 'whatsapp_business_management'].filter((p) => !info.scopes.includes(p))
  if (lacking.length) return { ok: false, error: `The token has no permission for WhatsApp (${lacking.join(', ')}). Generate it again with these ticked.` }

  const [phone, tier, siblings] = await Promise.all([
    fetchPhoneNumberInfo(phoneId, token),
    fetchNumberLimit(phoneId, token),
    graphFetch<{ data: any[] }>(`${wabaId}/phone_numbers`, token, { query: { fields: 'id', limit: '100' } }),
  ])
  if (!phone.ok) return { ok: false, error: `The token cannot open this number: ${phone.error.message}` }
  if (!siblings.ok) return { ok: false, error: `The token cannot open this WhatsApp account: ${siblings.error.message}` }
  if (!(siblings.data.data ?? []).some((p) => String(p.id) === phoneId)) return { ok: false, error: 'This number is not in this WhatsApp account. Check both IDs.' }

  const { error } = await db.from('whatsapp_config').upsert({
    user_id: userId, phone_number_id: phoneId, waba_id: wabaId, access_token: encrypt(token),
    display_phone_number: phone.data.display_phone_number, verified_name: phone.data.verified_name, quality_rating: phone.data.quality_rating ?? null, messaging_tier: tier,
    connection_status: 'connected', connection_error: null, last_verified_at: new Date().toISOString(),
  }, { onConflict: 'user_id' })
  if (error) return { ok: false, error: taken(error, 'WhatsApp number') }

  // Adds this app next to any other one. It takes nothing away from old software and never registers the number.
  const news = await subscribeWebhook(wabaId, token)
  if (news.ok) await db.from('whatsapp_config').update({ webhook_subscribed: true }).eq('user_id', userId)
  const notes = [news.ok ? 'WhatsApp news is switched on for this app.' : `Meta did not switch on the news of this WhatsApp account: ${news.error.message}`]
  if (!isRegistered(phone.data)) notes.push('The number is not registered for this kind of connection yet, so it cannot send.')
  return { ok: true, name: phone.data.display_phone_number, notes }
}

export async function chooseDataset({ db, userId, token }: Ctx, datasetId: string): Promise<Choice> {
  const set = await graphFetch<{ id: string; name?: string }>(datasetId, token, { query: { fields: 'id,name' } })
  if (!set.ok) return { ok: false, error: `The token cannot open this dataset: ${set.error.message}` }
  const { error } = await db.from('b2b_config').upsert({ user_id: userId, dataset_id: datasetId, capi_access_token: encrypt(token) }, { onConflict: 'user_id' })
  if (error) return { ok: false, error: error.message }
  return { ok: true, name: set.data.name ?? datasetId, notes: ['Sending starts with the switch in Leads > Setup.'] }
}

/** A number works here once Meta has it on the Cloud API. */
export const isRegistered = (phone: any) => phone?.platform_type === 'CLOUD_API' && (!phone.status || phone.status === 'CONNECTED')
