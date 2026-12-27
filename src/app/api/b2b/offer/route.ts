import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { getB2bConfig } from '@/lib/b2b/config'
import { templateTitle } from '@/lib/b2b/facts'
import { offerOf, readOffer, textConflicts, type Offer } from '@/lib/b2b/offer'
import { toFlow } from '@/lib/workflows/engine'
import { templateNames } from '@/lib/workflows/message'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The offer, and the messages whose numbers no longer say the same. */
async function view(supabase: any, offer: Offer) {
  const { data: rows } = await supabase.from('flows').select('*, flow_nodes (node_key, node_type, position, config)')
  const flows = (rows ?? []).map(toFlow)
  const names = templateNames(flows)
  const { data: texts } = names.length ? await supabase.from('message_templates').select('name, body_text').in('name', names) : { data: [] }
  const behind = (texts ?? []).flatMap((t: any) => {
    const wrong = textConflicts(t.body_text, offer)
    const flow = flows.find((f: any) => f.nodes.some((n: any) => n.config.template_name === t.name))
    return wrong.length && flow ? [{ title: templateTitle(t.name), wrong, flow: { id: flow.id, name: flow.name } }] : []
  })
  return { offer, behind }
}

export async function GET() {
  return withAuth(async ({ supabase, userId }) => view(supabase, offerOf(await getB2bConfig(supabase, userId))))
}

export async function PUT(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<any>(request)
    let offer: Offer
    try {
      offer = readOffer(body.offer)
    } catch (e: any) {
      badRequest(e.message)
    }
    const { error } = await supabase.from('b2b_config').upsert({ user_id: userId, offer }, { onConflict: 'user_id' })
    if (error) badRequest(error.message)
    return view(supabase, offer)
  })
}
