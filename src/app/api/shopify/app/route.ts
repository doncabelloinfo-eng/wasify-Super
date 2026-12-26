import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { DATABASE_BEHIND, isMissingColumn } from '@/lib/checks'
import { encryptionKeyStatus } from '@/lib/config'
import { encrypt } from '@/lib/crypto'
import { appForScreen } from '@/lib/shopify/app'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Keep the Client ID and secret of the merchant's Shopify app. They wait next
 * to the current connection and take over once Shopify has accepted them.
 */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody(request)
    const clientId = String(body.client_id ?? '').trim()
    const secret = String(body.client_secret ?? '').trim()

    if (!/^[a-f0-9]{32}$/i.test(clientId)) badRequest('The Client ID is 32 letters and digits. Copy it from Dev Dashboard > your app > Settings > Credentials.')
    if (/^shp(at|ca|pa|ua)_/i.test(secret)) badRequest('That is an access token, not the Client secret. Copy the Client secret from Dev Dashboard > your app > Settings > Credentials.')
    if (!/^(shpss_)?[a-f0-9]{32,}$/i.test(secret)) badRequest('That does not look like a Client secret. Copy it from Dev Dashboard > your app > Settings > Credentials.')
    const key = encryptionKeyStatus()
    if (!key.ok) badRequest(key.message)

    const { data, error } = await supabase.from('shopify_config')
      .upsert({ user_id: userId, pending_client_id: encrypt(clientId), pending_client_secret: encrypt(secret) }, { onConflict: 'user_id' })
      .select('*').single()
    if (error) badRequest(isMissingColumn(error) ? DATABASE_BEHIND : error.message)
    return { app: appForScreen(data) }
  })
}

/** Forget keys that were pasted but never accepted. */
export async function DELETE() {
  return withAuth(async ({ supabase, userId }) => {
    const { data, error } = await supabase.from('shopify_config')
      .update({ pending_client_id: null, pending_client_secret: null }).eq('user_id', userId).select('*').maybeSingle()
    if (error) badRequest(isMissingColumn(error) ? DATABASE_BEHIND : error.message)
    return { app: appForScreen(data) }
  })
}
