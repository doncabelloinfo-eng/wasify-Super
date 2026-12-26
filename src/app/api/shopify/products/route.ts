import { withAuth, badRequest } from '@/lib/api'
import { getShopifyConfig } from '@/lib/shopify/admin'
import { syncProducts } from '@/lib/shopify/sync'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Fetch the products alone, without a single consumer order or cart. */
export async function POST() {
  return withAuth(async ({ userId }) => {
    const config = await getShopifyConfig(userId)
    if (!config) return badRequest('Connect Shopify first')
    return syncProducts(createServiceClient(), config)
  })
}
