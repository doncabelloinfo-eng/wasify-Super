import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { metaApp } from '@/lib/meta/app'
import { chooseDataset, chooseNumber, choosePage, type Choice } from '@/lib/meta/choose'
import { findAssets, inspectToken } from '@/lib/meta/token'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** The saved token of this account, checked at Meta. */
async function connection(userId: string) {
  const db = createServiceClient()
  const { data: row } = await db.from('whatsapp_config').select('*').eq('user_id', userId).maybeSingle()
  const app = metaApp(row)
  if (!app.token) return badRequest('Save the System User token first')
  const checked = await inspectToken(app, app.token)
  if (!checked.ok) return badRequest(checked.error)
  return { db, userId, row, app, token: app.token, info: checked.info }
}

/** The Pages, numbers and datasets the token can reach. */
export async function GET() {
  return withAuth(async ({ userId }) => {
    const { token, info, row } = await connection(userId)
    return findAssets(token, info, { waba_id: row?.waba_id, business_id: row?.business_id })
  })
}

/** Use one of them. */
export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    const body = await jsonBody(request)
    const id = String(body.id ?? '').trim()
    if (!/^\d{5,20}$/.test(id)) badRequest('An ID at Meta is a number, without spaces or letters')
    const ctx = await connection(userId)

    let result: Choice
    if (body.kind === 'page') {
      const verify = secretOf((await getB2bConfig(ctx.db, userId)).verify_token)
      if (!verify) return badRequest('Press "Save and check" in step 2 once more')
      result = await choosePage(ctx, id, verify, body.replace === true)
    } else if (body.kind === 'number') {
      const waba = String(body.waba_id ?? '').trim()
      if (!/^\d{5,20}$/.test(waba)) badRequest('Enter the ID of the WhatsApp account too')
      result = await chooseNumber(ctx, id, waba)
    } else if (body.kind === 'dataset') result = await chooseDataset(ctx, id)
    else return badRequest('Choose a Page, a number or a dataset')

    return result.ok ? result : badRequest(result.error)
  })
}
