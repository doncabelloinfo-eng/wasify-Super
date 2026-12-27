import { CLOSED_STAGES, isStageKey, SEGMENT_LABEL, STAGES, stageDef, stageIndex, templateVars, type Segment, type StageKey } from '@/lib/b2b/facts'
import { KIT_RULE_LABEL, type KitRule } from '@/lib/b2b/offer'
import { countNumbers } from './vars'

/**
 * What a workflow is, without a database or a browser: its steps, what starts
 * it, how a condition is decided and what a lead would get. The builder on the
 * screen, the preview and the engine that really runs it all use this file, so
 * what somebody sees is what happens.
 *
 * A workflow is a tree of steps. Every step names the one after it, and the
 * first in the list is where it begins.
 */

/** draft: does nothing. review: runs, but every message waits for a person. active: sends by itself. */
export type FlowStatus = 'draft' | 'review' | 'active'
export const STATUS_LABEL: Record<FlowStatus, string> = { draft: 'Draft', review: 'Ask me first', active: 'Live' }

export type TriggerType = 'none' | 'lead_created' | 'stage' | 'account_open' | 'order_paid' | 'keyword' | 'first_message'
export type NodeType = 'template' | 'message' | 'email' | 'buttons' | 'wait' | 'if' | 'stage' | 'tag' | 'assign' | 'notify' | 'ai' | 'goto' | 'end'

export type RuleField = 'segment' | 'kit' | 'stage' | 'replied' | 'account' | 'zone' | 'source' | 'tracking' | 'tag'
/** The field has one of the values, or with `not` none of them. */
export type Rule = { field: RuleField; not?: boolean; values: string[] }
export type Branch = { id: string; name: string; any?: boolean; rules: Rule[]; next?: string }
export type Unit = 'minutes' | 'hours' | 'days'

export type NodeConfig = {
  next?: string
  title?: string
  /** template: the approved text, and the one still in use while a new text waits for Meta. */
  template_name?: string
  template_language?: string
  previous?: string
  /** What {{1}}, {{2}}… stand for, when the template itself does not say. */
  vars?: string[]
  subject?: string
  body?: string
  /** Only sent while they have not written: it exists to get an answer. */
  nudge?: boolean
  /** If it cannot be sent, go on with the next step instead of ending here. */
  optional?: boolean
  /** Not held back until 09:00: it answers something they did just now. */
  any_hour?: boolean
  /** Fixed name of a message, so it goes out once per lead whichever workflow sends it. */
  key?: string
  amount?: number
  unit?: Unit
  until?: 'time' | 'reply'
  next_reply?: string
  branches?: Branch[]
  buttons?: Array<{ id: string; title: string; next?: string }>
  stage?: StageKey
  tag_id?: string
  tag_name?: string
  remove?: boolean
  agent_id?: string
  text?: string
  on?: boolean
}
export type FlowNode = { key: string; type: NodeType; config: NodeConfig }

export type TriggerConfig = {
  stage?: StageKey
  keywords?: string[]
  match?: 'contains' | 'exact' | 'starts_with'
  rules?: Rule[]
  /** What ends it early for a lead: a stage (that one or a later one), 'account_open' or 'reply'. */
  exits?: string[]
  /** Every new event starts it again, and the earlier round stops. */
  restart?: boolean
}
export type Flow = {
  id: string
  name: string
  status: FlowStatus
  trigger_type: TriggerType
  trigger_config: TriggerConfig
  nodes: FlowNode[]
}

export const CHAT_TRIGGERS: TriggerType[] = ['keyword', 'first_message']
export const isChat = (type: string) => CHAT_TRIGGERS.includes(type as TriggerType)
export const MAX_NODES = 80
export const newKey = () => `n${Math.random().toString(36).slice(2, 10)}`

/* ------------------------------------------------------------------ */
/* Conditions                                                          */
/* ------------------------------------------------------------------ */

export type Facts = {
  segment: Segment | null
  kit: KitRule | null
  stage: StageKey | null
  replied: boolean
  account: 'none' | 'requested' | 'open'
  zone: string
  source: string
  tracking: boolean
  tags: string[]
}

export const FIELD_LABEL: Record<RuleField, string> = {
  segment: 'Type of business', kit: 'Free kit', stage: 'Stage', replied: 'They have written to us', account: 'Wholesale account',
  zone: 'Area on the map', source: 'Came from', tracking: 'Kit has a tracking link', tag: 'Tag',
}
const UNKNOWN = { value: 'unknown', label: 'Not known' }
export const FIELD_VALUES: Record<Exclude<RuleField, 'tag'>, Array<{ value: string; label: string }>> = {
  segment: [...Object.entries(SEGMENT_LABEL).map(([value, label]) => ({ value, label })), UNKNOWN],
  kit: [...Object.entries(KIT_RULE_LABEL).map(([value, label]) => ({ value, label })), UNKNOWN],
  stage: STAGES.map((s) => ({ value: s.key, label: s.name })),
  replied: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
  account: [{ value: 'none', label: 'Not asked for' }, { value: 'requested', label: 'Waiting for approval' }, { value: 'open', label: 'Open' }],
  zone: [{ value: 'free', label: 'Free' }, { value: 'taken', label: 'Taken' }, { value: 'unknown', label: 'Not checked' }],
  source: [{ value: 'meta_form', label: 'Meta form' }, { value: 'whatsapp', label: 'WhatsApp' }, { value: 'email', label: 'Email' }, { value: 'shopify', label: 'Website' }],
  tracking: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
}

function valuesOf(field: RuleField, f: Facts): string[] {
  switch (field) {
    case 'tag': return f.tags
    case 'replied': return [f.replied ? 'yes' : 'no']
    case 'tracking': return [f.tracking ? 'yes' : 'no']
    case 'zone': return [f.zone || 'unknown']
    default: return [f[field] ?? 'unknown']
  }
}

/** No rules at all is a yes: nothing was asked. */
export function matches(rules: Rule[] | undefined, facts: Facts, any = false): boolean {
  const list = (rules ?? []).filter((r) => r.values?.length)
  if (!list.length) return true
  const hit = (r: Rule) => valuesOf(r.field, facts).some((v) => r.values.includes(v)) !== !!r.not
  return any ? list.some(hit) : list.every(hit)
}

export function describeRule(r: Rule, tagName: (id: string) => string = (id) => id): string {
  const label = (v: string) => (r.field === 'tag' ? tagName(v) : FIELD_VALUES[r.field].find((x) => x.value === v)?.label ?? v)
  return `${FIELD_LABEL[r.field]} ${r.not ? 'is not' : 'is'} ${r.values.map(label).join(' or ') || '…'}`
}

/* ------------------------------------------------------------------ */
/* Steps and the ways out of them                                      */
/* ------------------------------------------------------------------ */

export function waitMinutes(c: NodeConfig): number {
  const n = Number(c.amount ?? 0)
  return n * (c.unit === 'days' ? 1440 : c.unit === 'minutes' ? 1 : 60)
}
export function waitLabel(c: NodeConfig): string {
  const n = Number(c.amount ?? 0)
  const unit = c.unit ?? 'hours'
  return `${n} ${n === 1 ? unit.slice(0, -1) : unit}`
}

export type Exit = { id: string; label: string; next?: string }

/** The ways out of a step. One without a label is simply "and then". */
export function exitsOf(node: FlowNode): Exit[] {
  const c = node.config
  switch (node.type) {
    case 'goto': case 'end': return []
    case 'wait': return c.until === 'reply'
      ? [{ id: 'reply', label: 'They answer', next: c.next_reply }, { id: 'next', label: `No answer after ${waitLabel(c)}`, next: c.next }]
      : [{ id: 'next', label: '', next: c.next }]
    case 'if': return [
      ...(c.branches ?? []).map((b) => ({ id: b.id, label: b.name || 'Unnamed', next: b.next })),
      { id: 'next', label: 'Everybody else', next: c.next },
    ]
    case 'buttons': return [
      ...(c.buttons ?? []).map((b) => ({ id: b.id, label: b.title || 'Button', next: b.next })),
      { id: 'next', label: 'Another answer', next: c.next },
    ]
    default: return [{ id: 'next', label: '', next: c.next }]
  }
}

export function setExit(node: FlowNode, exit: string, next: string | undefined): FlowNode {
  const c = node.config
  if (exit === 'reply' && node.type === 'wait') return { ...node, config: { ...c, next_reply: next } }
  if (exit !== 'next' && node.type === 'if') return { ...node, config: { ...c, branches: (c.branches ?? []).map((b) => (b.id === exit ? { ...b, next } : b)) } }
  if (exit !== 'next' && node.type === 'buttons') return { ...node, config: { ...c, buttons: (c.buttons ?? []).map((b) => (b.id === exit ? { ...b, next } : b)) } }
  return { ...node, config: { ...c, next } }
}

/** All steps from this one on, this one included. */
export function stepsFrom(nodes: FlowNode[], key: string | undefined, seen = new Set<string>()): Set<string> {
  const node = key && !seen.has(key) ? nodes.find((n) => n.key === key) : null
  if (!node) return seen
  seen.add(node.key)
  for (const e of exitsOf(node)) stepsFrom(nodes, e.next, seen)
  return seen
}

/** Where somebody ends up who is sent to this step: a "Go to" only points further. */
export function landing(nodes: FlowNode[], key: string | undefined): string | undefined {
  for (let i = 0; i < MAX_NODES; i++) {
    const node = nodes.find((n) => n.key === key)
    if (node?.type !== 'goto') return node?.key
    key = node.config.next
  }
  return undefined
}

/** Which way out of an If / else fits this lead. */
/** The stage a lead is closed at from this step on, when nothing is sent or waited for before that. */
export function closesAs(nodes: FlowNode[], key: string | undefined): StageKey | null {
  for (let i = 0; i < MAX_NODES && key; i++) {
    const node = nodes.find((n) => n.key === key)
    if (!node || isMessage(node.type) || ['wait', 'if', 'end'].includes(node.type)) return null
    if (node.type === 'stage' && node.config.stage && CLOSED_STAGES.includes(node.config.stage)) return node.config.stage
    key = node.config.next
  }
  return null
}

export function pickExit(node: FlowNode, facts: Facts): Exit {
  const hit = (node.config.branches ?? []).find((b) => matches(b.rules, facts, b.any))
  const exits = exitsOf(node)
  return (hit && exits.find((e) => e.id === hit.id)) || exits[exits.length - 1]
}

/** An If / else led to this step. Would it still do so for the lead as it is now? */
export function stillLeads(nodes: FlowNode[], asked: string | null | undefined, key: string, facts: Facts): boolean {
  const node = asked ? nodes.find((n) => n.key === asked && n.type === 'if') : null
  return !node || landing(nodes, pickExit(node, facts).next) === key
}

/** Put a step in at this place. What followed goes on after it, or in its first branch. */
export function insertAt(nodes: FlowNode[], at: { from: string; exit: string } | null, node: FlowNode): FlowNode[] {
  const after = at ? exitsOf(nodes.find((n) => n.key === at.from)!).find((e) => e.id === at.exit)?.next : nodes[0]?.key
  const first = exitsOf(node)[0]
  const placed = after && first ? setExit(node, first.id, after) : node
  if (!at) return [placed, ...nodes]
  const next = [...nodes.map((n) => (n.key === at.from ? setExit(n, at.exit, node.key) : n)), placed]
  return first ? next : prune(next)
}

/** Take a step out. What follows it moves up; with branches, everything under them goes too. */
export function removeStep(nodes: FlowNode[], key: string): FlowNode[] {
  const node = nodes.find((n) => n.key === key)
  if (!node) return nodes
  const exits = exitsOf(node)
  const next = exits.length === 1 ? exits[0].next : undefined
  const root = nodes[0].key === key
  let rest = nodes.filter((n) => n.key !== key).map((n) => {
    let out = n
    for (const e of exitsOf(n)) if (e.next === key) out = setExit(out, e.id, next)
    return out
  })
  if (root) rest = next ? [...rest.filter((n) => n.key === next), ...rest.filter((n) => n.key !== next)] : []
  return prune(rest)
}

/** Steps nothing leads to any more, and jumps to a step that is gone. */
export function prune(nodes: FlowNode[]): FlowNode[] {
  if (!nodes.length) return nodes
  const kept = stepsFrom(nodes, nodes[0].key)
  return nodes.filter((n) => kept.has(n.key))
}

/**
 * Draw as a tree what may have been saved as a web: a step that two others
 * lead to stays under the first, and the second gets a "Go to" in its place.
 */
export function asTree(nodes: FlowNode[]): FlowNode[] {
  if (!nodes.length) return nodes
  const out = new Map(nodes.map((n) => [n.key, n]))
  const placed = new Set<string>()
  const extra: FlowNode[] = []
  const visit = (key: string) => {
    placed.add(key)
    for (const e of exitsOf(out.get(key)!)) {
      if (!e.next) continue
      if (!out.has(e.next)) out.set(key, setExit(out.get(key)!, e.id, undefined))
      else if (placed.has(e.next)) {
        const jump: FlowNode = { key: newKey(), type: 'goto', config: { next: e.next } }
        extra.push(jump)
        out.set(key, setExit(out.get(key)!, e.id, jump.key))
      } else visit(e.next)
    }
  }
  visit(nodes[0].key)
  return [...nodes.filter((n) => placed.has(n.key)).map((n) => out.get(n.key)!), ...extra]
}

/* ------------------------------------------------------------------ */
/* What a lead would get                                               */
/* ------------------------------------------------------------------ */

export type PreviewStep = { node: FlowNode; minutes: number; branch?: string }

/** Follow the steps for a lead like this one, as if they never answer. */
export function preview(flow: Pick<Flow, 'nodes'>, facts: Facts): PreviewStep[] {
  const out: PreviewStep[] = []
  let f = facts
  let minutes = 0
  let key: string | undefined = flow.nodes[0]?.key
  for (let i = 0; key && i < MAX_NODES; i++) {
    const node: FlowNode | undefined = flow.nodes.find((n) => n.key === key)
    if (!node) break
    const c = node.config
    const step: PreviewStep = { node, minutes }
    out.push(step)
    if (node.type === 'end' || node.type === 'buttons') break
    if (node.type === 'if') {
      const exit = pickExit(node, f)
      step.branch = exit.id
      key = exit.next
      continue
    }
    if (node.type === 'wait') minutes += waitMinutes(c)
    if (node.type === 'stage' && c.stage) {
      f = { ...f, stage: c.stage }
      if (CLOSED_STAGES.includes(c.stage)) break
    }
    key = c.next
  }
  return out
}

/** A step never moves a lead back: a person, or an order, was quicker. */
export const mayMove = (from: StageKey, to: StageKey) => from !== to && (CLOSED_STAGES.includes(to) || (!CLOSED_STAGES.includes(from) && stageIndex(to) > stageIndex(from)))

/** Does this news end the workflow early? Closing a lead always does, and is not asked here. */
export const endsIt = (exits: string[] | undefined, news: { stage?: StageKey; account_open?: boolean; reply?: boolean }): boolean =>
  (exits ?? []).some((e) =>
    e === 'account_open' ? !!news.account_open
      : e === 'reply' ? !!news.reply
      : !!news.stage && isStageKey(e) && !CLOSED_STAGES.includes(news.stage) && stageIndex(news.stage) >= stageIndex(e))

/** Would this workflow start for a lead that has just reached this stage? */
export const startsAtStage = (flow: Flow, to: StageKey, facts: Facts) =>
  flow.status !== 'draft' && flow.trigger_type === 'stage' && flow.trigger_config.stage === to && matches(flow.trigger_config.rules, facts)

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

export const TRIGGERS: Array<{ type: TriggerType; label: string; sub: string }> = [
  { type: 'lead_created', label: 'New lead from the form', sub: 'Somebody sends the Meta form' },
  { type: 'stage', label: 'Lead reaches a stage', sub: 'Moved by a person, an order or a workflow' },
  { type: 'account_open', label: 'Wholesale account opens', sub: 'You approve the company in Shopify' },
  { type: 'order_paid', label: 'An order is paid', sub: 'A wholesale order, not the free kit' },
  { type: 'keyword', label: 'They write a word', sub: 'A WhatsApp message with one of your keywords' },
  { type: 'first_message', label: 'They write for the first time', sub: 'The first WhatsApp message of a contact' },
]

export function describeTrigger(type: string, c: TriggerConfig): string {
  if (type === 'stage') return c.stage ? `Lead reaches “${stageDef(c.stage)?.name ?? c.stage}”` : 'Lead reaches a stage'
  if (type === 'keyword') return c.keywords?.length ? `They write “${c.keywords.join('”, “')}”` : 'They write a word'
  return TRIGGERS.find((t) => t.type === type)?.label ?? 'No trigger yet'
}

export const ACTIONS: Array<{ type: NodeType; label: string; sub: string; group: 'Messages' | 'Timing and conditions' | 'Lead and team'; only?: 'chat' | 'lead' }> = [
  { type: 'template', label: 'Send WhatsApp', sub: 'An approved text. Reaches them at any time', group: 'Messages' },
  { type: 'message', label: 'Send a free text', sub: 'Only within 24 hours after they wrote', group: 'Messages' },
  { type: 'email', label: 'Send email', sub: 'From your own address', group: 'Messages', only: 'lead' },
  { type: 'buttons', label: 'Ask with buttons', sub: 'Up to 3 answers to tap', group: 'Messages', only: 'chat' },
  { type: 'wait', label: 'Wait', sub: 'For some time, or until they answer', group: 'Timing and conditions' },
  { type: 'if', label: 'If / else', sub: 'A different way for different leads', group: 'Timing and conditions' },
  { type: 'goto', label: 'Go to a step', sub: 'Continue at another place of this workflow', group: 'Timing and conditions' },
  { type: 'end', label: 'End', sub: 'Nothing more happens', group: 'Timing and conditions' },
  { type: 'stage', label: 'Move to a stage', sub: 'Never moves a lead back', group: 'Lead and team' },
  { type: 'tag', label: 'Add or remove a tag', sub: 'On the contact', group: 'Lead and team' },
  { type: 'assign', label: 'Give the chat to a person', sub: 'The AI agent stops answering it', group: 'Lead and team' },
  { type: 'notify', label: 'Tell the team', sub: 'A note in the bell', group: 'Lead and team' },
  { type: 'ai', label: 'AI agent on or off', sub: 'For this chat only', group: 'Lead and team' },
]
export const actionOf = (type: string) => ACTIONS.find((a) => a.type === type)

export function newNode(type: NodeType): FlowNode {
  const config: NodeConfig =
    type === 'wait' ? { amount: 1, unit: 'days', until: 'time' }
      : type === 'if' ? { branches: [{ id: newKey(), name: 'Branch 1', rules: [{ field: 'segment', values: [] }] }] }
      : type === 'buttons' ? { body: '', buttons: [{ id: newKey(), title: '' }] }
      : type === 'ai' ? { on: false }
      : {}
  return { key: newKey(), type, config }
}

/** True when the step puts words in front of a customer. */
export const isMessage = (type: NodeType) => ['template', 'message', 'email', 'buttons'].includes(type)

/* ------------------------------------------------------------------ */
/* Is it finished?                                                     */
/* ------------------------------------------------------------------ */

export type Issue = { key: string | null; message: string }
export type TemplateInfo = {
  name: string; status: string; body_text: string; language?: string; vars?: unknown
  header_type?: string | null; header_text?: string | null; buttons?: any[] | null
}

/** A picture, or a link that is different for everybody: a workflow has nothing to put there. */
export const needsMore = (t: TemplateInfo) =>
  ['image', 'video', 'document'].includes(t.header_type ?? '') || countNumbers(t.header_text ?? '') > 0 ||
  !!t.buttons?.some((b) => b.dynamic || b.kind === 'copy_code' || countNumbers(b.url ?? '') > 0)

/** What has to be put right before it may run. `live` also asks for Meta's approval. */
export function problems(flow: Pick<Flow, 'trigger_type' | 'trigger_config' | 'nodes'>, templates: TemplateInfo[], live: boolean): Issue[] {
  const out: Issue[] = []
  const t = flow.trigger_config ?? {}
  const say = (key: string | null, message: string) => out.push({ key, message })
  if (flow.trigger_type === 'none' || !TRIGGERS.some((x) => x.type === flow.trigger_type)) say(null, 'Choose what starts it')
  if (flow.trigger_type === 'stage' && !t.stage) say(null, 'Choose the stage that starts it')
  if (flow.trigger_type === 'keyword' && !t.keywords?.length) say(null, 'Add at least one keyword')
  if ((t.rules ?? []).some((r) => !r.values.length)) say(null, 'A condition of the trigger has no value')
  if (!flow.nodes.length) say(null, 'Add a first step')

  const chat = isChat(flow.trigger_type)
  const keys = new Set(flow.nodes.map((n) => n.key))
  const byName = new Map(templates.map((x) => [x.name, x]))
  for (const n of flow.nodes) {
    const c = n.config
    for (const e of exitsOf(n)) if (e.next && !keys.has(e.next)) say(n.key, 'The next step is missing')
    switch (n.type) {
      case 'template': {
        const row = c.template_name ? byName.get(c.template_name) : null
        if (!c.template_name) say(n.key, 'Choose or write the message')
        else if (!row) say(n.key, 'This message no longer exists in Templates')
        else if (needsMore(row)) say(n.key, 'Messages with a picture, a file or a personal link cannot be sent by a workflow yet')
        else if (countNumbers(row.body_text) > (c.vars?.length || templateVars(row.name, row.vars).length)) say(n.key, 'Say what each blank of the message stands for')
        else if (live && row.status !== 'APPROVED' && byName.get(c.previous ?? '')?.status !== 'APPROVED') say(n.key, 'Meta has not approved this message yet')
        break
      }
      case 'message': if (!c.body?.trim()) say(n.key, 'The text is empty'); break
      case 'email':
        if (!c.subject?.trim() || !c.body?.trim()) say(n.key, 'The email needs a subject and a text')
        if (chat) say(n.key, 'Email only works in a workflow for leads')
        break
      case 'buttons':
        if (!chat) say(n.key, 'Buttons only work when the workflow starts with their message')
        if (!c.body?.trim()) say(n.key, 'The question is empty')
        if (!c.buttons?.length || c.buttons.some((b) => !b.title.trim())) say(n.key, 'Every button needs a label')
        break
      case 'wait': if (!(waitMinutes(c) > 0)) say(n.key, 'Say how long to wait'); break
      case 'if':
        if (!c.branches?.length) say(n.key, 'Add a branch')
        for (const b of c.branches ?? []) if (!b.rules.length || b.rules.some((r) => !r.values.length)) say(n.key, `“${b.name || 'Unnamed'}” has a condition without a value`)
        break
      case 'stage': if (!c.stage) say(n.key, 'Choose the stage'); break
      case 'tag': if (!c.tag_id && !c.tag_name) say(n.key, 'Choose the tag'); break
      case 'notify': if (!c.text?.trim()) say(n.key, 'Write what the team should read'); break
      case 'goto':
        if (!c.next) say(n.key, 'Choose the step to go to')
        else if (circles(flow.nodes, n)) say(n.key, 'This goes round in circles. Put a Wait in between')
        break
    }
  }
  return out
}

/** Does this "Go to" come back to itself without ever waiting on the way? */
function circles(nodes: FlowNode[], from: FlowNode): boolean {
  const seen = new Set<string>()
  const todo = [from.config.next]
  while (todo.length) {
    const key = todo.pop()
    const node = nodes.find((n) => n.key === key)
    if (!node || seen.has(node.key) || node.type === 'wait' || node.type === 'buttons') continue
    if (node.key === from.key) return true
    seen.add(node.key)
    todo.push(...(node.type === 'goto' ? [node.config.next] : exitsOf(node).map((e) => e.next)))
  }
  return false
}

/** Conditions the screen and the engine can read, or nothing. */
export const cleanRules = (input: unknown): Rule[] =>
  (Array.isArray(input) ? input : []).filter((r) => r && typeof r.field === 'string' && r.field in FIELD_LABEL).map((r) => ({
    field: r.field, ...(r.not ? { not: true } : {}), values: (Array.isArray(r.values) ? r.values : []).map(String),
  }))

/** Only what belongs in a workflow, whatever the browser or an imported file sent. */
export function cleanNodes(input: unknown): FlowNode[] {
  if (!Array.isArray(input)) throw new Error('The steps are missing')
  if (input.length > MAX_NODES) throw new Error(`A workflow can have ${MAX_NODES} steps at most`)
  const seen = new Set<string>()
  return prune(input.map((n: any) => {
    const type = n?.type as NodeType
    if (!actionOf(type)) throw new Error(`Unknown step “${String(n?.type).slice(0, 30)}”`)
    const key = String(n.key ?? '')
    if (!/^[\w-]{1,40}$/.test(key) || seen.has(key)) throw new Error('Two steps have the same name')
    seen.add(key)
    const config = n.config && typeof n.config === 'object' && !Array.isArray(n.config) ? { ...n.config } : {}
    if (type === 'if') config.branches = list(config.branches).map((b) => ({ ...b, id: String(b.id ?? newKey()), name: String(b.name ?? ''), rules: cleanRules(b.rules) }))
    if (type === 'buttons') config.buttons = list(config.buttons).slice(0, 3).map((b) => ({ ...b, id: String(b.id ?? newKey()), title: String(b.title ?? '').slice(0, 20) }))
    if (config.stage && !isStageKey(config.stage)) delete config.stage
    return { key, type, config }
  }))
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])
