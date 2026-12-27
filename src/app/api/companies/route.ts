import { HttpError, withAuth } from '@/lib/api'
import { COMPANIES_QUERY, toCompany, type Company } from '@/lib/b2b/companies'
import { adminGraphql, getShopifyConfig, type AdminResult } from '@/lib/shopify/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const PAGES = 10

/** Every B2B company of the shop, newest first, with the lead it came from. */
export async function GET() {
  return withAuth(async ({ supabase, userId }) => {
    const config = await getShopifyConfig(userId)
    if (!config) return { connected: false, companies: [] }

    const companies: Company[] = []
    let after: string | null = null
    let more = true
    for (let page = 0; page < PAGES && more; page++) {
      const res: AdminResult<any> = await adminGraphql(config.store_domain, config.token, COMPANIES_QUERY, { after })
      if (!res.ok) throw new HttpError(502, `Shopify did not give the companies: ${res.error}`)
      companies.push(...res.data.companies.nodes.map(toCompany))
      more = res.data.companies.pageInfo.hasNextPage
      after = res.data.companies.pageInfo.endCursor
    }

    const { data: leads, error } = await supabase.from('b2b_leads').select('id, segment, stage, shopify_company_id')
      .not('shopify_company_id', 'is', null).is('duplicate_of', null).order('created_at').limit(5000)
    if (error) throw new Error(error.message)
    const byCompany = new Map((leads ?? []).map((l: any) => [String(l.shopify_company_id).split('/').pop(), l]))
    return {
      connected: true,
      more,
      companies: companies.map((c) => {
        const lead: any = byCompany.get(c.id)
        return { ...c, segment: lead?.segment ?? c.segment, lead: lead ? { id: lead.id, stage: lead.stage } : null }
      }),
    }
  })
}
