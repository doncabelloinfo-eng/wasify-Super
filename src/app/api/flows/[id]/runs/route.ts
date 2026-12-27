import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { createServiceClient } from '@/lib/supabase/server'
import { stopRun } from '@/lib/workflows/engine'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }
const WHO = 'contacts:contact_id (name, phone, email)'

/** Who went through it and what happened to them. */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const [runs, events] = await Promise.all([
      supabase.from('flow_runs').select(`id, status, current_node, context, resume_after, started_at, ended_at, lead_id, ${WHO}, b2b_leads:lead_id (business_name)`)
        .eq('flow_id', id).order('started_at', { ascending: false }).limit(100),
      supabase.from('flow_events').select(`id, run_id, node_key, status, detail, created_at, ${WHO}`).eq('flow_id', id).order('created_at', { ascending: false }).limit(200),
    ])
    const error = runs.error ?? events.error
    if (error) badRequest(error.message)
    return { runs: runs.data ?? [], events: events.data ?? [] }
  })
}

/** Take one person out. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const { run_id } = await jsonBody<{ run_id?: string }>(request)
    const { data: run } = await supabase.from('flow_runs').select('*').eq('id', run_id ?? '').eq('flow_id', id).eq('status', 'active').maybeSingle()
    if (!run) notFound('They are no longer in this workflow')
    await stopRun(createServiceClient(), run, 'taken out by hand')
    return { ok: true }
  })
}
