import { ALERT_TEMPLATE, baseKind, MESSAGES, templateTitle, templateVars, type Segment } from '@/lib/b2b/facts'
import { actionOf, type Flow, type FlowNode, type TemplateInfo } from './model'
import { fillNamed, fillNumbered, type Values } from './vars'

/** The words a step sends. The screen and the engine both ask here, so what is shown is what goes out. */

export type Library = Record<string, TemplateInfo>
export type Words = {
  text: string
  subject: string
  /** For a chat that is closed: the template to use, and what goes in its blanks. */
  template: { name: string; language: string; params: string[]; text: string } | null
}

export const library = (rows: TemplateInfo[] | null | undefined): Library => Object.fromEntries((rows ?? []).map((r) => [r.name, r]))

const ownText = (name: string | undefined) => Object.values(MESSAGES).find((m) => m.template === name)

/** Our own texts work before they are saved as templates. */
function rowOf(name: string | undefined, lib: Library): TemplateInfo | null {
  if (!name) return null
  if (lib[name]) return lib[name]
  const own = ownText(name)
  return own ? { name, status: 'MISSING', body_text: own.body, language: 'es', vars: own.vars } : null
}

export function wordsOf(node: FlowNode, lib: Library, values: Values): Words | null {
  const c = node.config
  if (node.type === 'message' || node.type === 'buttons') return { text: fillNamed(c.body ?? '', values).trim(), subject: '', template: null }
  if (node.type === 'email') return { text: fillNamed(c.body ?? '', values).trim(), subject: fillNamed(c.subject ?? '', values).trim(), template: null }
  if (node.type !== 'template') return null

  const row = rowOf(c.template_name, lib)
  if (!row) return null
  const paramsOf = (r: TemplateInfo) => (r === row && c.vars?.length ? c.vars : templateVars(r.name, r.vars)).map((v) => values[v as keyof Values] ?? '')
  const params = paramsOf(row)
  // A text that was changed waits for Meta. Until then the approved one goes out.
  const before = row.status === 'APPROVED' ? null : rowOf(c.previous, lib)
  const use = before?.status === 'APPROVED' ? before : row
  return {
    text: fillNumbered(row.body_text, params),
    subject: fillNamed(c.subject || ownText(row.name)?.subject || '', values).trim(),
    template: { name: use.name, language: use.language || 'es', params: paramsOf(use), text: fillNumbered(use.body_text, paramsOf(use)) },
  }
}

/** What the team calls this step. */
export function nodeTitle(node: FlowNode): string {
  const c = node.config
  if (c.title) return c.title
  if (node.type === 'template' && c.template_name) return templateTitle(c.template_name)
  if (node.type === 'email' && c.subject) return c.subject
  return actionOf(node.type)?.label ?? 'Step'
}

/** A message queued before there were workflows: only its name says what it is. */
export function namedMessage(kind: string, segment: Segment | null): FlowNode | null {
  const base = baseKind(kind)
  const key = [`${base}_${segment}`, base, `${base}_SAL`].find((k) => k in MESSAGES)
  if (!key) return null
  const m = MESSAGES[key]
  return { key, type: 'template', config: { template_name: m.template, subject: m.subject, nudge: m.nudge, any_hour: ['M1', 'W1'].includes(base) } }
}

export type JobRow = { kind: string; payload?: { flow_id?: string; run_id?: string; node?: string; title?: string; asked?: string | null; copy?: boolean } | null }

/** The step a queued message belongs to. Null: not a message, or its step was removed. */
export function nodeOfJob(job: JobRow, flows: Flow[], segment: Segment | null): FlowNode | null {
  if (!job.payload?.node) return namedMessage(job.kind, segment)
  return flows.find((f) => f.id === job.payload!.flow_id)?.nodes.find((n) => n.key === job.payload!.node) ?? null
}

/** Every template the steps of these workflows use. */
export const templateNames = (flows: Array<Pick<Flow, 'nodes'>>) =>
  [...new Set(flows.flatMap((f) => f.nodes.flatMap((n) => [n.config.template_name, n.config.previous])).filter((n): n is string => !!n && n !== ALERT_TEMPLATE.name))]
