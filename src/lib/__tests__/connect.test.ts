import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { encrypt } from '@/lib/crypto'
import { appIdOf, maySpeakFor, metaApp, webhookSigner } from '@/lib/meta/app'
import { chooseNumber, choosePage } from '@/lib/meta/choose'
import { readForm } from '@/lib/meta/form'
import { findAssets, inspectToken, type TokenInfo } from '@/lib/meta/token'
import { safeNext } from '@/lib/safe-next'
import { missingScopes, SHOPIFY_SCOPES } from '@/lib/shopify/admin'
import { appForScreen, appToConnect, connectedApp, webhookSender } from '@/lib/shopify/app'
import { serverRegion, shopifyRefusal } from '@/lib/shopify/check'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')
const saved = { ...process.env }

beforeEach(() => {
  process.env.ENCRYPTION_KEY = 'a'.repeat(64)
  process.env.NEXT_PUBLIC_SITE_URL = 'https://desk.test.app'
  for (const k of ['META_APP_ID', 'META_APP_SECRET', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'VERCEL_REGION']) delete process.env[k]
})
afterEach(() => {
  process.env = { ...saved }
  vi.restoreAllMocks()
})

/** Meta, answering from a list: the first entry whose path is in the address wins. */
function meta(answers: Array<[string, unknown, number?]>) {
  const calls: Array<{ method: string; path: string; body: any }> = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any) => {
    const url = new URL(String(input))
    const path = url.pathname.replace(/^\/v[\d.]+\//, '')
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(init.body) : null })
    const hit = answers.find(([p]) => (p.startsWith('POST ') ? init?.method === 'POST' && path === p.slice(5) : init?.method !== 'POST' && path === p))
    return hit ? new Response(JSON.stringify(hit[1]), { status: hit[2] ?? 200 }) : new Response(JSON.stringify({ error: { message: `no answer for ${path}`, code: 100 } }), { status: 400 })
  })
  return calls
}

/** A database that only remembers what was written to it, and may hold one saved row. */
function database(row: any = null) {
  const writes: Array<{ table: string; row: any }> = []
  const chain: any = { eq: () => chain, maybeSingle: async () => ({ data: row }), then: (done: any) => done({ data: null, error: null }) }
  const db = { from: (table: string) => ({ select: () => chain, upsert: (row: any) => (writes.push({ table, row }), chain), update: (row: any) => (writes.push({ table, row }), chain) }) }
  return { db, writes }
}

const INFO: TokenInfo = { app_id: '1008', type: 'SYSTEM_USER', scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'], expiresAt: null, targets: {} }
const APP = { appId: '10080', appSecret: 'app-secret', token: 'EAAtoken' }

describe('who may bring news from Meta', () => {
  const body = '{"entry":[{"id":"111111"}]}'
  const sign = (secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
  const rows = (...list: Array<[string, string]>) => async () => list.map(([user_id, secret]) => ({ user_id, app_secret: encrypt(secret) }))

  it('accepts the app of the environment for every account, without asking the database', async () => {
    process.env.META_APP_SECRET = 'shared'
    const owners = vi.fn(async () => [])
    expect(await webhookSigner(body, sign('shared'), owners)).toBe('any')
    expect(owners).not.toHaveBeenCalled()
  })
  it('lets the app of one account speak for that account alone', async () => {
    const signer = await webhookSigner(body, sign('mine'), rows(['me', 'mine'], ['victim', 'theirs']))
    expect(signer).toEqual(new Set(['me']))
    expect(maySpeakFor(signer as Set<string>, 'me')).toBe(true)
    expect(maySpeakFor(signer as Set<string>, 'victim')).toBe(false)
  })
  it('refuses a wrong signature, an empty one, and everything when no secret is known', async () => {
    expect(await webhookSigner(body, sign('other'), rows(['me', 'mine']))).toBe('invalid')
    expect(await webhookSigner(body, '', rows(['me', 'mine']))).toBe('invalid')
    expect(await webhookSigner(body, sign(''), async () => [{ user_id: 'me', app_secret: null }])).toBe('unconfigured')
    process.env.META_APP_SECRET = 'shared'
    expect(await webhookSigner(body, sign('other'), async () => [])).toBe('invalid')
  })
  it('checks who signed before either webhook touches an account', () => {
    for (const [file, use] of [['src/app/api/whatsapp/webhook/route.ts', 'handleChange(db, change'], ['src/app/api/meta/webhook/route.ts', '.insert({']]) {
      const route = read(file)
      expect(route.indexOf("if (signer === 'invalid')"), file).toBeGreaterThan(0)
      expect(route.indexOf("if (signer === 'invalid')"), file).toBeLessThan(route.indexOf(use))
      expect(route, file).toContain('maySpeakFor(signer')
    }
  })
})

describe('the Meta app and its token', () => {
  it('ignores an App ID that is no number, such as the e-mail address saved on the live row', () => {
    expect(appIdOf({ app_id: 'someone@example.com' })).toBeNull()
    expect(appIdOf({ app_id: '1000200030004000' })).toBe('1000200030004000')
    expect(appIdOf({ app_id: encrypt('1000200030004000') })).toBe('1000200030004000')
  })
  it('never takes the token from the environment, where every account that signs up could use it', () => {
    process.env.META_SYSTEM_USER_TOKEN = 'EAAshared'
    expect(metaApp({}).token).toBeNull()
  })
  it('refuses the token of another app, an ended one, and a secret that does not fit', async () => {
    meta([['debug_token', { data: { app_id: '999', is_valid: true } }]])
    expect(await inspectToken(APP, 'x')).toMatchObject({ ok: false, error: expect.stringContaining('another app') })
    vi.restoreAllMocks()
    meta([['debug_token', { data: { app_id: '10080', is_valid: false, error: { message: 'Session has expired' } } }]])
    expect(await inspectToken(APP, 'x')).toMatchObject({ ok: false, error: expect.stringContaining('Session has expired') })
    vi.restoreAllMocks()
    meta([['debug_token', { error: { message: 'Invalid OAuth access token signature.', code: 190 } }, 400]])
    expect(await inspectToken(APP, 'x')).toMatchObject({ ok: false, error: expect.stringContaining('do not belong together') })
  })
  it('reads the end date, and leaves out account IDs a number type has already rounded', async () => {
    meta([['debug_token', { data: { app_id: 10080, is_valid: true, expires_at: 1798761600, data_access_expires_at: 0, scopes: ['a'], granular_scopes: [{ scope: 'w', target_ids: ['10012345678901234', 10012345678901234, 12345] }, { scope: 'all' }] } }]])
    const res = await inspectToken(APP, 'x')
    expect(res).toMatchObject({ ok: true, info: { expiresAt: '2027-01-01T00:00:00.000Z', targets: { w: ['10012345678901234', '12345'], all: [] } } })
  })
  it('finds accounts in whichever way answers, once each', async () => {
    meta([
      ['me/businesses', { data: [{ id: '31', name: 'Don Cabello' }] }],
      ['me/accounts', { data: [{ id: '71', name: 'Page' }] }],
      ['31/owned_pages', { data: [{ id: '71', name: 'Page' }, { id: '72', name: 'Second' }] }],
      ['31/owned_whatsapp_business_accounts', { data: [{ id: '81', name: 'WABA' }] }],
      ['81/phone_numbers', { data: [{ id: '91', display_phone_number: '+34 600', verified_name: 'DC' }] }],
      ['31/owned_pixels', { data: [{ id: '61', name: 'Dataset' }] }],
    ])
    const found = await findAssets('EAA', INFO, {})
    expect(found.pages.map((p) => p.id)).toEqual(['71', '72'])
    expect(found.numbers).toEqual([{ id: '91', waba_id: '81', name: '+34 600 · DC' }])
    expect(found.datasets).toEqual([{ id: '61', name: 'Dataset' }])
  })
})

describe('choosing a number or a Page', () => {
  const phone: [string, unknown] = ['91', { verified_name: 'DC', display_phone_number: '+34 600', platform_type: 'CLOUD_API', status: 'CONNECTED' }]

  it('saves nothing when the number is in another WhatsApp account', async () => {
    const { db, writes } = database()
    meta([phone, ['81/phone_numbers', { data: [{ id: '92' }] }]])
    expect(await chooseNumber({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '91', '81')).toMatchObject({ ok: false })
    expect(writes).toEqual([])
  })
  it('saves nothing when the token may not send', async () => {
    const { db, writes } = database()
    meta([phone])
    expect(await chooseNumber({ db, userId: 'me', app: APP, token: 'EAA', info: { ...INFO, scopes: [] } }, '91', '81')).toMatchObject({ ok: false })
    expect(writes).toEqual([])
  })
  it('switches on the news and never registers the number', async () => {
    const { db, writes } = database()
    const calls = meta([phone, ['81/phone_numbers', { data: [{ id: '91' }] }], ['POST 81/subscribed_apps', { success: true }]])
    expect(await chooseNumber({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '91', '81')).toMatchObject({ ok: true, name: '+34 600' })
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['81/subscribed_apps'])
    expect(JSON.stringify(writes)).not.toContain('"EAA"') // encrypted before it is stored
  })
  it('registers only from its own route, with the number typed back', () => {
    const files = ['src/lib/meta/choose.ts', 'src/lib/meta/check.ts', 'src/app/api/meta/connect/route.ts', 'src/app/api/meta/assets/route.ts', 'src/app/api/meta/check/route.ts']
    for (const f of files) expect(read(f), f).not.toMatch(/registerPhoneNumber|\/register`/)
    const route = read('src/app/api/meta/register/route.ts')
    expect(route.indexOf('digits(body.confirm)')).toBeLessThan(route.indexOf('await registerPhoneNumber('))
  })

  const page: Array<[string, unknown]> = [['71', { id: '71', name: 'Page', access_token: 'EAApage' }], ['71/leadgen_forms', { data: [{ id: '1' }] }]]
  it('leaves Page news alone that already go to another system', async () => {
    const { db, writes } = database()
    const calls = meta([...page, ['10080/subscriptions', { data: [{ object: 'page', callback_url: 'https://old.example/hook', fields: [{ name: 'feed' }] }] }]])
    const res = await choosePage({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '71', 'verify')
    expect(res).toMatchObject({ ok: true, notes: expect.arrayContaining([expect.stringContaining('https://old.example/hook')]) })
    expect(res).toMatchObject({ elsewhere: 'https://old.example/hook' }) // so the screen can ask
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    expect(writes[0].row).toMatchObject({ page_id: '71', page_name: 'Page' }) // the 15-minute check still brings the leads
  })
  it('keeps the other fields when it adds the leads', async () => {
    const { db } = database()
    const calls = meta([...page, ['10080/subscriptions', { data: [{ object: 'page', callback_url: 'https://desk.test.app/api/meta/webhook', fields: [{ name: 'feed' }] }] }], ['POST 10080/subscriptions', { success: true }], ['POST 71/subscribed_apps', { success: true }]])
    await choosePage({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '71', 'verify')
    expect(calls.find((c) => c.method === 'POST' && c.path === '10080/subscriptions')!.body).toMatchObject({ object: 'page', fields: 'leadgen,feed', verify_token: 'verify' })
  })
  it('forgets the lead form when another Page is chosen, and keeps it for the same one', async () => {
    const saved = { page_id: '70', lead_form_id: '5', lead_form_name: 'Old', lead_form_boxes: [{ key: 'a' }], intake_enabled: true }
    for (const [page_id, reset] of [['70', true], ['71', false]] as const) {
      const { db, writes } = database({ ...saved, page_id })
      meta([...page, ['10080/subscriptions', { data: [] }], ['POST 10080/subscriptions', { success: true }], ['POST 71/subscribed_apps', { success: true }]])
      expect(await choosePage({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '71', 'verify')).toMatchObject({ ok: true })
      if (reset) expect(writes[0].row).toMatchObject({ lead_form_id: null, lead_form_boxes: [], intake_enabled: false })
      else expect(writes[0].row).not.toHaveProperty('lead_form_id')
      vi.restoreAllMocks()
    }
  })
  it('reads a form with the checkbox keys Meta gives', async () => {
    meta([['5', {
      id: '5', name: 'DEMO_DC_B2B_ES_ALL_v1',
      questions: [{ key: 'tipo_de_negocio', type: 'CUSTOM', options: [{ key: 'tienda', value: 'Tienda' }] }],
      legal_content: { id: '9', custom_disclaimer: { checkboxes: [
        { key: 'k1', text: 'Acepto que me contacten por WhatsApp y email', is_required: true },
        { key: 'k2', text: 'Acepto recibir llamadas de un asistente de voz', is_required: false },
      ] } },
    }], ['6', { id: '6', name: 'No boxes', questions: [] }]])
    const read = await readForm('5', 'EAApage')
    expect(read).toMatchObject({ ok: true, form: { name: 'DEMO_DC_B2B_ES_ALL_v1', answers: [{ text: 'Tienda', becomes: 'TIE' }] } })
    expect(read.ok && read.form.boxes.map((b) => [b.key, b.required, b.use])).toEqual([['k1', true, 'contact'], ['k2', false, 'call']])
    expect(await readForm('6', 'EAApage')).toMatchObject({ ok: true, form: { boxes: [], answers: [] } })
    expect(await readForm('7', 'EAApage')).toMatchObject({ ok: false })
  })
  it('saves nothing when the forms cannot be read', async () => {
    const { db, writes } = database()
    meta([page[0]])
    expect(await choosePage({ db, userId: 'me', app: APP, token: 'EAA', info: INFO }, '71', 'verify')).toMatchObject({ ok: false })
    expect(writes).toEqual([])
  })
})

describe('the Shopify app of an account', () => {
  const keys = (id: string, secret: string) => ({ client_id: encrypt(id), client_secret: encrypt(secret) })
  const waiting = () => ({ pending_client_id: encrypt('new'), pending_client_secret: encrypt('new-secret') })

  it('keeps answering with the connected app while new keys wait for Connect', () => {
    process.env.SHOPIFY_CLIENT_ID = 'env'
    process.env.SHOPIFY_CLIENT_SECRET = 'env-secret'
    expect(connectedApp(waiting())).toMatchObject({ clientId: 'env', source: 'env' })
    expect(appToConnect(waiting())).toMatchObject({ clientId: 'new', source: 'pending' })
    expect(connectedApp({ ...keys('own', 'own-secret'), ...waiting() })).toMatchObject({ clientId: 'own', source: 'saved' })
  })
  it('knows news of the app used before, so it is not taken for a forgery or handled twice', () => {
    process.env.SHOPIFY_CLIENT_ID = 'env'
    process.env.SHOPIFY_CLIENT_SECRET = 'env-secret'
    const sign = (secret: string) => createHmac('sha256', secret).update('{}').digest('base64')
    const row = keys('own', 'own-secret')
    expect(webhookSender(row, '{}', sign('own-secret'))).toBe('connected')
    expect(webhookSender(row, '{}', sign('env-secret'))).toBe('previous')
    expect(webhookSender(row, '{}', sign('somebody'))).toBe('unknown')
    expect(webhookSender({}, '{}', sign('env-secret'))).toBe('connected')
  })
  it('shows the ID and never the secret', () => {
    expect(JSON.stringify(appForScreen({ ...keys('own', 'own-secret'), ...waiting() }))).not.toContain('secret')
  })
  it('counts write as read, as Shopify reports it', () => {
    expect(missingScopes(SHOPIFY_SCOPES.filter((s) => s !== 'read_orders').join(','))).toEqual([])
    expect(missingScopes('read_checkouts,read_customers,write_discounts,read_fulfillments,write_orders,read_products')).toEqual(['write_customers', 'read_metaobjects'])
  })
})

describe('why Shopify said no', () => {
  it('names the region of this server when the address is refused', () => {
    process.env.VERCEL_REGION = 'syd1'
    expect(shopifyRefusal({ status: 403, error: 'Forbidden' }).fix).toContain('ap-southeast-2')
    expect(serverRegion('iad1')).toEqual({ vercel: 'iad1', aws: 'us-east-1' })
  })
  it('tells protected customer data, a missing permission and a removed app apart', () => {
    expect(shopifyRefusal({ error: '[{"message":"This app is not approved to access the Customer object."}]' }).detail).toContain('protected customer data')
    expect(shopifyRefusal({ error: '[{"message":"This app is not approved to use the phoneNumber field."}]' }).detail).toContain('phone number')
    expect(shopifyRefusal({ error: '[{"message":"Access denied for customers field.","extensions":{"code":"ACCESS_DENIED"}}]' }).detail).toContain('permission is missing')
    expect(shopifyRefusal({ status: 401, error: 'Unauthorized' }).fix).toContain('Connect')
  })
})

describe('nothing secret reaches the browser', () => {
  it('leaves every secret column out of the integrations answer', () => {
    const route = read('src/app/api/integrations/route.ts')
    const from = route.search(/const \{\s+access_token/)
    expect(from).toBeGreaterThan(0)
    const stripped = route.slice(from, route.indexOf('...shSafe'))
    for (const c of ['access_token', 'refresh_token', 'client_id', 'client_secret', 'pending_client_id', 'pending_client_secret']) expect(stripped, c).toContain(`${c}: _`)
  })
})

describe('coming back after signing in', () => {
  it('only ever goes to a page of this app', () => {
    expect(safeNext('/api/shopify/install?shop=a.myshopify.com&hmac=1')).toBe('/api/shopify/install?shop=a.myshopify.com&hmac=1')
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '', null]) expect(safeNext(bad), String(bad)).toBe('/')
  })
  it('keeps the signed install link whole on the way through the sign-in', () => {
    const middleware = read('src/middleware.ts')
    expect(middleware).toContain("'/api/shopify/install'")
    expect(middleware).toContain('pathname + request.nextUrl.search')
  })
})
