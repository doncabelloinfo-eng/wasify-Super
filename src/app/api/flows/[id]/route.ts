import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { getB2bConfig } from '@/lib/b2b/config'
import { offerOf } from '@/lib/b2b/offer'
import { createServiceClient } from '@/lib/supabase/server'
import { loadFlow, stopRun, switchFlow, toFlow } from '@/lib/workflows/engine'
import { cleanNodes, isChat, problems, STATUS_LABEL, type FlowStatus } from '@/lib/workflows/model'
import { readTrigger, saveNodes } from '@/lib/workflows/store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }
const TEMPLATE = 'id, name, language, category, status, rejected_reason, header_type, header_text, body_text, buttons, vars, meta_template_id'

async function view(supabase: any, userId: string, id: string) {
  const { data: row } = await supabase.from('flows').select('*, flow_nodes (node_key, node_type, position, config)').eq('id', id).maybeSingle()
  if (!row) notFound('Workflow not found')
  const [templates, tags, agents, runs, held, config] = await Promise.all([
    supabase.from('message_templates').select(TEMPLATE).order('name'),
    supabase.from('tags').select('id, name').order('name'),
    supabase.from('agents').select('id, name').order('name'),
    supabase.from('flow_runs').select('current_node').eq('flow_id', id).eq('status', 'active').limit(5000),
    supabase.from('b2b_jobs').select('payload').eq('status', 'held').eq('payload->>flow_id', id).limit(5000),
    getB2bConfig(supabase, userId),
  ])
  const standing: Record<string, number> = {}
  for (const r of runs.data ?? []) standing[r.current_node] = (standing[r.current_node] ?? 0) + 1
  const { user_id: _owner, ...flow } = toFlow(row)
  return {
    flow: { ...flow, description: row.description, entered: row.entered_count, completed: row.completed_count, version: row.version },
    templates: templates.data ?? [], tags: tags.data ?? [], agents: agents.data ?? [], offer: offerOf(config),
    standing, waiting: held.data?.length ?? 0,
  }
}

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(({ supabase, userId }) => view(supabase, userId, id))
}

/** Save the steps and settings, or switch between Draft, Ask me first and Live. */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<any>(request)
    const now = await loadFlow(supabase, id)
    if (!now) notFound('Workflow not found')
    const { data: row } = await supabase.from('flows').select('version').eq('id', id).single()
    const version = row?.version ?? 1

    const next = { ...now }
    const patch: Record<string, unknown> = {}
    if ('name' in body) {
      patch.name = next.name = String(body.name ?? '').trim().slice(0, 120)
      if (!next.name) badRequest('Give the workflow a name')
    }
    if ('trigger_type' in body) Object.assign(next, readTrigger(body)), Object.assign(patch, readTrigger(body))
    if ('nodes' in body) {
      try {
        next.nodes = cleanNodes(body.nodes)
      } catch (e: any) {
        badRequest(e.message)
      }
    }
    const to: FlowStatus = body.status ?? now.status
    if (!(to in STATUS_LABEL)) badRequest('Unknown status')
    if (to === 'review' && isChat(next.trigger_type)) badRequest('An answer in a chat cannot wait for you. Switch it to Live or Draft.')
    if (to !== 'draft') {
      const { data: templates } = await supabase.from('message_templates').select(TEMPLATE)
      const issues = problems(next, templates ?? [], to === 'active')
      if (issues.length) badRequest(body.status ? `Not ready yet. ${issues[0].message}.` : `Not saved, because this workflow is running. ${issues[0].message}.`, { issues })
    }

    // The queue and the runs are changed with the server's own access, for a
    // workflow RLS has just let this user read.
    const db = createServiceClient()
    const { data: saved, error } = await supabase.from('flows').update({ ...patch, version: version + 1 })
      .eq('id', id).eq('version', Number(body.version) || version).select('id')
    if (error) badRequest(error.message)
    if (!saved?.length) badRequest('Somebody else changed this workflow in the meantime. Reload it first.')
    if ('nodes' in body) {
      const gone = await saveNodes(supabase, userId, id, next.nodes)
      if (gone.length) {
        const { data: lost } = await db.from('flow_runs').select('*').eq('flow_id', id).eq('status', 'active').in('current_node', gone)
        for (const run of lost ?? []) await stopRun(db, run, 'the step they were at was removed')
      }
    }
    const stopped = to !== now.status ? await switchFlow(db, now, to) : 0
    return { ...(await view(supabase, userId, id)), stopped }
  })
}

export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const flow = await loadFlow(supabase, id)
    if (!flow) notFound('Workflow not found')
    await switchFlow(createServiceClient(), flow, 'draft')
    const { error } = await supabase.from('flows').delete().eq('id', id)
    if (error) badRequest(error.message)
    return { ok: true }
  })
}
