import { withAuth, jsonBody, badRequest } from '@/lib/api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  return withAuth(async ({ supabase }) => {
    const [pipelines, stages, deals, agents, leads] = await Promise.all([
      supabase.from('pipelines').select('*').order('created_at'),
      supabase.from('pipeline_stages').select('*').order('position'),
      supabase
        .from('deals')
        .select('*, contacts:contact_id (id, name, phone, email)')
        .is('closed_at', null)
        .order('position'),
      supabase.from('agents').select('id, name'),
      supabase.from('b2b_leads').select('id, deal_id').not('deal_id', 'is', null).limit(5000),
    ])
    const leadOf = new Map((leads.data ?? []).map((l) => [l.deal_id, l.id]))

    return {
      pipelines: pipelines.data ?? [],
      stages: stages.data ?? [],
      // A card that belongs to a B2B lead opens that lead.
      deals: (deals.data ?? []).map((d) => ({ ...d, lead_id: leadOf.get(d.id) ?? null })),
      agents: agents.data ?? [],
    }
  })
}

export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const { name } = await jsonBody<{ name: string }>(request)
    if (!name?.trim()) badRequest('Pipeline name is required')

    const { data, error } = await supabase
      .from('pipelines')
      .insert({ user_id: userId, name })
      .select('*')
      .single()
    if (error) badRequest(error.message)

    await supabase.from('pipeline_stages').insert(
      [
        ['New lead', 10, false, false],
        ['Qualified', 30, false, false],
        ['Quote sent', 55, false, false],
        ['Negotiation', 75, false, false],
        ['Won', 100, true, false],
        ['Lost', 0, false, true],
      ].map(([name, prob, won, lost], i) => ({
        user_id: userId,
        pipeline_id: data.id,
        name,
        position: i,
        win_probability: prob,
        is_won: won,
        is_lost: lost,
      }))
    )

    return { pipeline: data }
  })
}
