import { graphFetch } from '@/lib/whatsapp/graph'
import { appToken, type MetaApp } from './app'
import { META_PERMISSIONS } from './permissions'

export type TokenInfo = {
  app_id: string
  type: string | null
  scopes: string[]
  /** When it ends. null: never. */
  expiresAt: string | null
  /** Accounts the token was given for, per permission. Empty: no list, or all of them. */
  targets: Record<string, string[]>
}

const date = (seconds: unknown) => (Number(seconds) > 0 ? new Date(Number(seconds) * 1000).toISOString() : null)

/** What Meta says about a token: whose app, which permissions, until when. */
export async function inspectToken(app: MetaApp, token: string): Promise<{ ok: true; info: TokenInfo } | { ok: false; error: string }> {
  const asApp = appToken(app)
  if (!asApp) return { ok: false, error: 'Save the App ID and the App secret first.' }
  const res = await graphFetch<{ data: any }>('debug_token', asApp, { query: { input_token: token } })
  if (!res.ok) {
    return {
      ok: false,
      error: [1, 101, 104, 190].includes(res.error.code ?? 0)
        ? 'The App ID and the App secret do not belong together. Copy both again from App settings > Basic.'
        : `Meta could not check the token: ${res.error.message}`,
    }
  }
  const d = res.data?.data ?? {}
  if (String(d.app_id ?? '') !== app.appId) {
    return { ok: false, error: d.app_id ? 'This token was made for another app. In Business settings > System users > Generate token, choose the app with the App ID above.' : 'Meta does not know this token. Copy it again, from the first letter to the last.' }
  }
  if (!d.is_valid) return { ok: false, error: `Meta says this token is no longer valid${d.error?.message ? ` (${d.error.message})` : ''}. Generate a new one in Business settings > System users.` }

  const targets: Record<string, string[]> = {}
  for (const g of d.granular_scopes ?? []) {
    // An ID that came as a number may already be rounded: WhatsApp accounts have 17 digits.
    targets[g.scope] = (g.target_ids ?? []).filter((id: unknown) => typeof id === 'string' || Number.isSafeInteger(id)).map(String)
  }
  const ends = [date(d.expires_at), date(d.data_access_expires_at)].filter((x): x is string => !!x).sort()
  return { ok: true, info: { app_id: String(d.app_id), type: d.type ?? null, scopes: d.scopes ?? [], expiresAt: ends[0] ?? null, targets } }
}

export const missingPermissions = (scopes: string[]) => Object.keys(META_PERMISSIONS).filter((p) => !scopes.includes(p))

/* ------------------------------------------------------------------ */
/* What the token can reach                                            */
/* ------------------------------------------------------------------ */

export type Asset = { id: string; name: string }
export type NumberAsset = Asset & { waba_id: string }
export type Assets = { pages: Asset[]; numbers: NumberAsset[]; datasets: Asset[]; problems: string[] }

/**
 * Meta has no single list of "everything this token may use", and which edge
 * answers depends on how the System User was given access. So every way is
 * asked at once, what answers is joined, and what refuses is left out.
 */
export async function findAssets(token: string, info: TokenInfo, known: { waba_id?: string | null; business_id?: string | null }): Promise<Assets> {
  const problems = new Set<string>()
  const list = async (path: string, fields: string): Promise<any[]> => {
    const res = await graphFetch<{ data?: any[] }>(path, token, { query: { fields, limit: '100' } })
    if (!res.ok) problems.add(res.error.message)
    return res.ok ? (res.data?.data ?? []) : []
  }
  const one = async (id: string, fields: string): Promise<any[]> => {
    const res = await graphFetch(id, token, { query: { fields } })
    return res.ok ? [res.data] : []
  }
  const all = async (jobs: Array<Promise<any[]>>) => {
    const byId = new Map<string, any>()
    for (const x of (await Promise.all(jobs)).flat()) if (x?.id && !byId.get(String(x.id))?.name) byId.set(String(x.id), { ...x, id: String(x.id), name: x.name ?? String(x.id) })
    return [...byId.values()]
  }

  const businesses = await all([
    list('me/businesses', 'id,name'),
    ...(known.business_id ? [one(known.business_id, 'id,name')] : []),
    ...(known.waba_id ? [one(known.waba_id, 'owner_business_info').then((r) => r.map((x) => x.owner_business_info))] : []),
  ])
  const perBusiness = (edges: string[], fields = 'id,name') => businesses.flatMap((b) => edges.map((edge) => list(`${b.id}/${edge}`, fields)))
  const targets = (...scopes: string[]) => [...new Set(scopes.flatMap((s) => info.targets[s] ?? []))]

  const [pages, accounts, datasets] = await Promise.all([
    all([
      list('me/accounts', 'id,name'), list('me/assigned_pages', 'id,name'),
      ...targets('leads_retrieval', 'pages_show_list', 'pages_manage_metadata').map((id) => one(id, 'id,name')),
      ...perBusiness(['owned_pages', 'client_pages']),
    ]),
    all([
      ...(known.waba_id ? [one(known.waba_id, 'id,name')] : []),
      ...targets('whatsapp_business_management', 'whatsapp_business_messaging').map((id) => one(id, 'id,name')),
      ...perBusiness(['owned_whatsapp_business_accounts', 'client_whatsapp_business_accounts']),
    ]),
    all([
      list('me/adaccounts', 'adspixels{id,name}').then((r) => r.flatMap((a) => a.adspixels?.data ?? [])),
      ...perBusiness(['owned_pixels', 'client_pixels']),
    ]),
  ])

  const numbers = (await Promise.all(accounts.map(async (waba) =>
    (await list(`${waba.id}/phone_numbers`, 'id,display_phone_number,verified_name')).map((p) => ({
      id: String(p.id), waba_id: waba.id as string, name: [p.display_phone_number, p.verified_name].filter(Boolean).join(' · ') || String(p.id),
    }))
  ))).flat()

  const plain = (x: any): Asset => ({ id: x.id, name: x.name })
  return { pages: pages.map(plain), numbers, datasets: datasets.map(plain), problems: [...problems] }
}
