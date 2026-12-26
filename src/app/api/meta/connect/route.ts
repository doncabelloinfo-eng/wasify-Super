import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { DATABASE_BEHIND, isMissingColumn } from '@/lib/checks'
import { canPersistTokens } from '@/lib/config'
import { encrypt, randomToken } from '@/lib/crypto'
import { metaApp } from '@/lib/meta/app'
import { chooseDataset, chooseNumber, choosePage, type Choice } from '@/lib/meta/choose'
import { inspectToken, missingPermissions } from '@/lib/meta/token'
import { siteUrl } from '@/lib/site-url'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** What the Connect Meta card shows. Secrets are reported as saved or not, never sent. */
async function view(db: any, userId: string) {
  const [{ data: row }, b2b] = await Promise.all([db.from('whatsapp_config').select('*').eq('user_id', userId).maybeSingle(), getB2bConfig(db, userId)])
  const app = metaApp(row)
  return {
    app: { app_id: app.appId, secret: row?.app_secret ? 'saved' : app.appSecret ? 'server' : null, has_token: !!app.token, expires_at: row?.meta_token_expires_at ?? null },
    number: row?.phone_number_id ? { id: row.phone_number_id, waba_id: row.waba_id, name: row.display_phone_number ?? row.phone_number_id, verified_name: row.verified_name, quality: row.quality_rating, tier: row.messaging_tier, status: row.connection_status, connected: !!row.access_token } : null,
    page: b2b.page_id ? { id: b2b.page_id, name: b2b.page_name ?? b2b.page_id } : null,
    dataset: b2b.dataset_id ? { id: b2b.dataset_id, name: b2b.dataset_id } : null,
    // Not a secret: it only proves to Meta that this address is ours, and it has to be typed there by hand.
    callback: { url: siteUrl() ? `${siteUrl()}/api/whatsapp/webhook` : null, verify_token: secretOf(row?.verify_token) },
  }
}

export async function GET() {
  return withAuth(({ userId }) => view(createServiceClient(), userId))
}

/**
 * Save the app and its System User token, once Meta says they are good.
 *
 * What already runs keeps its old token until the new one has worked on that
 * very number, Page or dataset.
 */
export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    const body = await jsonBody(request)
    const text = (k: string) => String(body[k] ?? '').trim()
    if (text('app_id') && !/^\d{5,20}$/.test(text('app_id'))) badRequest('The App ID is a number. Copy it from App settings > Basic.')
    if (text('app_secret') && !/^[a-f0-9]{32}$/i.test(text('app_secret'))) badRequest('The App secret is 32 letters and digits. Press Show next to it in App settings > Basic and copy it.')
    if (text('token') && !/^EAA\w{20,}$/.test(text('token'))) badRequest('That does not look like a System User token. It starts with EAA.')
    const storage = canPersistTokens()
    if (!storage.ok) badRequest(storage.message)

    const db = createServiceClient()
    const { data: row } = await db.from('whatsapp_config').select('*').eq('user_id', userId).maybeSingle()
    const saved = metaApp(row)
    const app = { appId: text('app_id') || saved.appId, appSecret: text('app_secret') || saved.appSecret, token: text('token') || saved.token }
    if (!app.appId) badRequest('Enter the App ID')
    if (!app.appSecret) badRequest('Enter the App secret')
    if (!app.token) badRequest('Enter the System User token')

    const checked = await inspectToken(app, app.token)
    if (!checked.ok) return badRequest(checked.error)

    const { error } = await db.from('whatsapp_config').upsert({
      user_id: userId,
      app_id: encrypt(app.appId),
      // The secret of the environment stays there: a copy would go stale the day it is changed.
      ...(text('app_secret') ? { app_secret: encrypt(app.appSecret) } : {}),
      meta_token: encrypt(app.token), meta_token_expires_at: checked.info.expiresAt,
      ...(row?.verify_token ? {} : { verify_token: encrypt(randomToken(16)) }),
    }, { onConflict: 'user_id' })
    if (error) badRequest(isMissingColumn(error) ? DATABASE_BEHIND : error.message)

    const b2b = await getB2bConfig(db, userId)
    let verify = secretOf(b2b.verify_token)
    if (!verify) {
      verify = randomToken(16)
      await db.from('b2b_config').upsert({ user_id: userId, verify_token: encrypt(verify) }, { onConflict: 'user_id' })
    }

    const ctx = { db, userId, app, token: app.token, info: checked.info }
    const again: Array<[string, Promise<Choice>]> = []
    if (row?.phone_number_id && row.waba_id) again.push(['WhatsApp number', chooseNumber(ctx, row.phone_number_id, row.waba_id)])
    if (b2b.page_id) again.push(['Page', choosePage(ctx, b2b.page_id, verify)])
    if (b2b.dataset_id) again.push(['Dataset', chooseDataset(ctx, b2b.dataset_id)])
    const notes = await Promise.all(again.map(async ([what, job]) => {
      const res = await job
      return { ok: res.ok, text: res.ok ? `${what} ${res.name}: works with the new token.` : `${what}: keeps its old connection. ${res.error}` }
    }))

    return { ...(await view(db, userId)), missing: missingPermissions(checked.info.scopes), notes }
  })
}
