import { withAuth, badRequest } from '@/lib/api'
import { createServiceClient } from '@/lib/supabase/server'
import { getB2bConfig } from '@/lib/b2b/config'
import { syncPriceList } from '@/lib/b2b/shopify'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function POST() {
  return withAuth(async ({ supabase, userId }) => {
    const { price_list_id } = await getB2bConfig(supabase, userId)
    if (!price_list_id) badRequest('Save the Shopify price list ID first')
    const res = await syncPriceList(createServiceClient(), userId, price_list_id!)
    if (!res.ok) badRequest(res.error ?? 'The prices could not be read')
    return { count: res.count }
  })
}
