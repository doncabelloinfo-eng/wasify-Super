import { withAuth, badRequest } from '@/lib/api'
import { isStageKey } from '@/lib/b2b/facts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return withAuth(async ({ supabase }) => {
    const url = new URL(request.url)
    let query = supabase
      .from('b2b_leads')
      .select('id, contact_id, source, is_test, segment, business_name, postal_code, zone_status, stage, stage_at, verification, verified_at, closed_at, campaign_name, form_name, created_at, contacts:contact_id (name, phone, email)')
      .is('duplicate_of', null)
      .is('cleaned_at', null)
      .order('created_at', { ascending: false })
      .limit(300)
    const stage = url.searchParams.get('stage')
    const segment = url.searchParams.get('segment')
    if (stage && isStageKey(stage)) query = query.eq('stage', stage)
    if (segment) query = query.eq('segment', segment)

    const { data, error } = await query
    if (error) badRequest(error.message)
    return { leads: data ?? [] }
  })
}
