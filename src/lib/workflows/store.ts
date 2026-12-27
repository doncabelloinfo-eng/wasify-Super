import { badRequest } from '@/lib/api'
import { isStageKey, templateDrafts } from '@/lib/b2b/facts'
import { READY } from './defaults'
import { templateNames } from './message'
import { cleanNodes, cleanRules, MAX_NODES, TRIGGERS, type FlowNode, type FlowStatus, type TriggerConfig, type TriggerType } from './model'

/** Saving workflows and carrying them from one account to another. */

type Draft = { name: string; description?: string | null; status?: FlowStatus; trigger_type: TriggerType; trigger_config: TriggerConfig; nodes: FlowNode[] }
export const FILE_KIND = 'leadnest-workflows'

export async function insertFlow(supabase: any, userId: string, flow: Draft): Promise<{ id: string; name: string }> {
  const { data, error } = await supabase.from('flows').insert({
    user_id: userId, name: flow.name.slice(0, 120), description: flow.description ?? null, status: flow.status ?? 'draft',
    trigger_type: flow.trigger_type, trigger_config: flow.trigger_config,
  }).select('id, name').single()
  if (error) badRequest(error.message)
  try {
    await saveNodes(supabase, userId, data.id, flow.nodes)
  } catch (e) {
    // Half a workflow is worse than none.
    await supabase.from('flows').delete().eq('id', data.id)
    throw e
  }
  return data
}

/** Write first, take away after: a lead on its way through never finds the workflow empty. */
export async function saveNodes(supabase: any, userId: string, flowId: string, nodes: FlowNode[]): Promise<string[]> {
  if (nodes.length) {
    const { error } = await supabase.from('flow_nodes').upsert(
      nodes.map((n, i) => ({ user_id: userId, flow_id: flowId, node_key: n.key, position: i, node_type: n.type, config: n.config })),
      { onConflict: 'flow_id,node_key' }
    )
    if (error) badRequest(error.message)
  }
  const { data: saved } = await supabase.from('flow_nodes').select('node_key').eq('flow_id', flowId)
  const kept = new Set(nodes.map((n) => n.key))
  const gone = (saved ?? []).map((n: any) => n.node_key).filter((k: string) => !kept.has(k))
  if (gone.length) await supabase.from('flow_nodes').delete().eq('flow_id', flowId).in('node_key', gone)
  return gone
}

/** Put texts we already have into the account, without touching one that is there. */
async function addTexts(supabase: any, userId: string, texts: any[]): Promise<number> {
  if (!texts.length) return 0
  const { data: existing } = await supabase.from('message_templates').select('name').in('name', texts.map((t) => t.name))
  const have = new Set((existing ?? []).map((t: any) => t.name))
  const rows = texts.filter((t) => !have.has(t.name)).map((t) => ({
    user_id: userId, name: t.name, language: t.language, category: t.category, status: 'DRAFT', header_type: 'none',
    body_text: t.body_text, buttons: [], sample_values: { body: t.samples ?? [], header: [] }, vars: t.vars ?? [],
  }))
  if (rows.length) {
    const { error } = await supabase.from('message_templates').insert(rows)
    if (error) badRequest(error.message)
  }
  return rows.length
}

/** Copies of ready-made workflows, with the texts they need. */
export async function installReady(supabase: any, userId: string, ids: string[]) {
  const chosen = READY.filter((r) => ids.includes(r.id))
  if (!chosen.length) badRequest('Choose a workflow')
  const names = templateNames(chosen)
  await addTexts(supabase, userId, templateDrafts().filter((t) => names.includes(t.name)))
  const { data: own } = await supabase.from('flows').select('name')
  const taken = new Set((own ?? []).map((f: any) => f.name))
  const added = []
  for (const r of chosen) {
    if (taken.has(r.name)) continue
    // The lead journey may run at once, because in this state nobody is
    // written to without a person pressing Send. A chat answers by itself.
    added.push(await insertFlow(supabase, userId, {
      name: r.name, description: r.about, status: r.group === 'Chat' ? 'draft' : 'review',
      trigger_type: r.trigger_type, trigger_config: r.trigger_config, nodes: r.nodes,
    }))
  }
  return added
}

/** What a file may carry. Ids of tags and people mean nothing in another account. */
export function toFile(flows: Draft[], texts: any[]) {
  return {
    kind: FILE_KIND, version: 1,
    workflows: flows.map((f) => ({
      name: f.name, description: f.description ?? null, trigger_type: f.trigger_type, trigger_config: f.trigger_config,
      nodes: f.nodes.map((n) => {
        const { tag_id: _tag, agent_id: _agent, ...config } = n.config
        return { key: n.key, type: n.type, config }
      }),
    })),
    texts: texts.map((t) => ({ name: t.name, language: t.language, category: t.category, body_text: t.body_text, vars: t.vars ?? [], samples: t.sample_values?.body ?? [] })),
  }
}

export async function importFile(supabase: any, userId: string, file: any) {
  if (file?.kind !== FILE_KIND || !Array.isArray(file.workflows)) badRequest('That is not a workflow file from this app')
  if (!file.workflows.length || file.workflows.length > 50) badRequest('A file can hold 1 to 50 workflows')
  let flows: Draft[]
  try {
    flows = file.workflows.map((f: any) => {
      const name = String(f?.name ?? '').trim()
      if (!name) throw new Error('A workflow in the file has no name')
      return { name, description: f.description ? String(f.description).slice(0, 300) : null, ...readTrigger(f), nodes: cleanNodes(f.nodes) }
    })
  } catch (e: any) {
    badRequest(e.message)
  }
  const texts = (Array.isArray(file.texts) ? file.texts : []).slice(0, flows.length * MAX_NODES)
    .filter((t: any) => /^[a-z0-9_]{1,120}$/.test(t?.name ?? '') && typeof t.body_text === 'string' && t.body_text.trim())
    .map((t: any) => ({
      name: t.name, body_text: t.body_text.slice(0, 1024), language: /^[a-z]{2}(_[A-Z]{2})?$/.test(t.language) ? t.language : 'es',
      category: t.category === 'UTILITY' ? 'UTILITY' : 'MARKETING',
      vars: Array.isArray(t.vars) ? t.vars.map(String).slice(0, 20) : [], samples: Array.isArray(t.samples) ? t.samples.map(String).slice(0, 20) : [],
    }))
  await addTexts(supabase, userId, texts)
  const added = []
  for (const f of flows) added.push(await insertFlow(supabase, userId, f))
  return added
}

export function readTrigger(input: any): { trigger_type: TriggerType; trigger_config: TriggerConfig } {
  const type = input?.trigger_type ?? 'none'
  if (type !== 'none' && !TRIGGERS.some((t) => t.type === type)) badRequest('Unknown trigger')
  const c = input?.trigger_config && typeof input.trigger_config === 'object' ? input.trigger_config : {}
  const words = (v: unknown) => (Array.isArray(v) ? v.map((w) => String(w).trim()).filter(Boolean) : [])
  return {
    trigger_type: type,
    trigger_config: {
      ...(isStageKey(c.stage) ? { stage: c.stage } : {}),
      ...(words(c.keywords).length ? { keywords: words(c.keywords).slice(0, 30) } : {}),
      ...(['contains', 'exact', 'starts_with'].includes(c.match) ? { match: c.match } : {}),
      ...(cleanRules(c.rules).length ? { rules: cleanRules(c.rules) } : {}),
      ...(words(c.exits).length ? { exits: words(c.exits).filter((e) => isStageKey(e) || ['account_open', 'reply'].includes(e)) } : {}),
      ...(c.restart ? { restart: true } : {}),
    },
  }
}
