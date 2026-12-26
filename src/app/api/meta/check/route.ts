import { withAuth } from '@/lib/api'
import { getB2bConfig } from '@/lib/b2b/config'
import { checkMeta } from '@/lib/meta/check'
import { siteUrl } from '@/lib/site-url'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Test every part of the Meta connection. Sends no message and changes nothing at Meta. */
export async function GET() {
  return withAuth(async ({ userId }) => {
    const db = createServiceClient()
    const [{ data: row }, b2b] = await Promise.all([db.from('whatsapp_config').select('*').eq('user_id', userId).maybeSingle(), getB2bConfig(db, userId)])
    return { checks: await checkMeta(db, userId, row, b2b, siteUrl()) }
  })
}
