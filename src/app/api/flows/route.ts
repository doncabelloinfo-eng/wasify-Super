import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { READY } from '@/lib/workflows/defaults'
import { loadFlow, toFlow } from '@/lib/workflows/engine'
import { templateNames } from '@/lib/workflows/message'
import { problems } from '@/lib/workflows/model'
import { importFile, insertFlow, installReady } from '@/lib/workflows/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  return withAuth(async ({ supabase }) => {
    const [flows, runs, held] = await Promise.all([
      supabase.from('flows').select('*, flow_nodes (node_key, node_type, position, config)').order('created_at'),
      supabase.from('flow_runs').select('flow_id').eq('status', 'active').limit(5000),
      supabase.from('b2b_jobs').select('payload').eq('status', 'held').limit(5000),
    ])
    if (flows.error) badRequest(flows.error.message)
    const all = (flows.data ?? []).map(toFlow)
    const names = templateNames(all)
    const { data: templates } = names.length ? await supabase.from('message_templates').select('*').in('name', names) : { data: [] }
    const tally = (rows: any[] | null, of: (r: any) => string | undefined) => {
      const out: Record<string, number> = {}
      for (const r of rows ?? []) if (of(r)) out[of(r)!] = (out[of(r)!] ?? 0) + 1
      return out
    }
    const active = tally(runs.data, (r) => r.flow_id)
    const waiting = tally(held.data, (r) => r.payload?.flow_id)
    return {
      flows: (flows.data ?? []).map((f: any, i: number) => ({
        id: f.id, name: f.name, description: f.description, status: f.status, trigger_type: f.trigger_type, trigger_config: f.trigger_config,
        entered: f.entered_count, active: active[f.id] ?? 0, waiting: waiting[f.id] ?? 0, steps: all[i].nodes.length,
        issues: problems(all[i], templates ?? [], f.status === 'active').length, created_at: f.created_at, updated_at: f.updated_at,
      })),
      ready: READY.map((r) => ({ id: r.id, group: r.group, name: r.name, about: r.about, have: all.some((f) => f.name === r.name) })),
    }
  })
}

/** A new one: empty, ready-made, a copy, or from a file. */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<any>(request)
    if (body.ready) return { added: await installReady(supabase, userId, [body.ready].flat().map(String)) }
    if (body.file) return { added: await importFile(supabase, userId, body.file) }
    if (body.copy) {
      const flow = await loadFlow(supabase, String(body.copy))
      if (!flow) notFound('Workflow not found')
      return { added: [await insertFlow(supabase, userId, { ...flow, status: 'draft', name: `${flow.name} (copy)` })] }
    }
    const name = String(body.name ?? '').trim()
    if (!name) badRequest('Give the workflow a name')
    return { added: [await insertFlow(supabase, userId, { name, trigger_type: 'none', trigger_config: {}, nodes: [] })] }
  })
}
