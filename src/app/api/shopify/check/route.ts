import { withAuth } from '@/lib/api'
import { checkShopify } from '@/lib/shopify/check'
import { siteUrl } from '@/lib/site-url'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Test every part of the Shopify connection. Reads only. */
export async function GET() {
  return withAuth(async ({ userId }) => {
    const db = createServiceClient()
    const { data: row } = await db.from('shopify_config').select('*').eq('user_id', userId).maybeSingle()
    return { checks: await checkShopify(db, row, siteUrl()) }
  })
}
