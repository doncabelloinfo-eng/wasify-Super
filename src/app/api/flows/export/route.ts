import { withAuth, notFound } from '@/lib/api'
import { toFlow } from '@/lib/workflows/engine'
import { templateNames } from '@/lib/workflows/message'
import { toFile } from '@/lib/workflows/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Workflows and their texts as one file, for another account of this app. ?id= for one of them. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id')
  return withAuth(async ({ supabase }) => {
    let query = supabase.from('flows').select('*, flow_nodes (node_key, node_type, position, config)').order('created_at')
    if (id) query = query.eq('id', id)
    const { data } = await query
    if (!data?.length) notFound('There is no workflow to export')
    const flows = data.map((f: any) => ({ ...toFlow(f), description: f.description }))
    const { data: texts } = await supabase.from('message_templates').select('name, language, category, body_text, vars, sample_values').in('name', templateNames(flows))
    return toFile(flows, texts ?? [])
  })
}
