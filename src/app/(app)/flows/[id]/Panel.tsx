'use client'

import { useRef, useState } from 'react'
import { Button, Input, Pill, Select, Textarea, Toggle, useToast, type PillTone } from '@/components/ui'
import { IconX } from '@/components/icons'
import { ALERT_TEMPLATE, isTeamTemplate, STAGES, templateTitle, templateVars, type StageKey } from '@/lib/b2b/facts'
import type { Offer } from '@/lib/b2b/offer'
import {
  ACTIONS, actionOf, isMessage, needsMore, newKey, TRIGGERS, type Branch, type FlowNode, type Issue, type NodeConfig, type NodeType,
  type TemplateInfo, type TriggerConfig, type TriggerType,
} from '@/lib/workflows/model'
import { countNumbers, fillNamed, toNamed, VARS, VAR_KEYS, type Values, type VarKey } from '@/lib/workflows/vars'
import { call, Rules, StepIcon, TextButton } from '../parts'

export type Template = TemplateInfo & { id: string; category: string; rejected_reason: string | null }
/** Words typed for a message, until the workflow is saved. */
export type Typed = { text: string; category: string; language: string }
export type Shared = {
  nodes: FlowNode[]
  chat: boolean
  templates: Template[]
  tags: Array<{ id: string; name: string }>
  agents: Array<{ id: string; name: string }>
  offer: Offer
  samples: Values
  titleOf: (n: FlowNode) => string
}

const TEMPLATE_TONE: Record<string, PillTone> = { APPROVED: 'green', PENDING: 'amber', DRAFT: 'gray', REJECTED: 'red', PAUSED: 'red', DISABLED: 'red' }
export const TEMPLATE_LABEL: Record<string, string> = { APPROVED: 'Approved by Meta', PENDING: 'Meta is checking it', DRAFT: 'Not sent to Meta yet', REJECTED: 'Meta refused it', PAUSED: 'Paused by Meta', DISABLED: 'Switched off by Meta' }

export function Panel({ title, icon, onClose, children }: { title: string; icon?: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside
      aria-label={title} className="flex w-[380px] shrink-0 flex-col border-l max-[900px]:fixed max-[900px]:inset-0 max-[900px]:z-[150] max-[900px]:w-full max-[900px]:border-0"
      style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
    >
      <div className="flex items-center gap-2.5 px-4 py-3" style={{ borderBottom: '1px solid var(--w-border)' }}>
        {icon}
        <h2 className="m-0 min-w-0 flex-1 text-[14.5px] font-bold">{title}</h2>
        <button aria-label="Close" onClick={onClose} className="w-icon-btn flex cursor-pointer items-center border-0 bg-transparent p-1" style={{ color: 'var(--w-muted)' }}><IconX size={17} /></button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 text-[13px]">{children}</div>
    </aside>
  )
}

/* ------------------------------------------------------------------ */

export function AddPanel({ chat, onAdd, onClose }: { chat: boolean; onAdd: (type: NodeType) => void; onClose: () => void }) {
  const usable = ACTIONS.filter((a) => !a.only || a.only === (chat ? 'chat' : 'lead'))
  return (
    <Panel title="Add a step" onClose={onClose}>
      {[...new Set(usable.map((a) => a.group))].map((group) => (
        <div key={group}>
          <Label>{group}</Label>
          <div className="flex flex-col gap-1.5">
            {usable.filter((a) => a.group === group).map((a) => (
              <button key={a.type} onClick={() => onAdd(a.type)} className="flex cursor-pointer items-center gap-3 rounded-lg border p-2.5 text-left" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}>
                <StepIcon type={a.type} size={30} />
                <span className="min-w-0"><span className="block text-[13px] font-semibold">{a.label}</span><span className="block text-[12px]" style={{ color: 'var(--w-muted)' }}>{a.sub}</span></span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </Panel>
  )
}

export function TriggerPanel({ type, config, tags, onChange, onClose }: {
  type: TriggerType; config: TriggerConfig; tags: Shared['tags']; onChange: (type: TriggerType, config: TriggerConfig) => void; onClose: () => void
}) {
  const put = (patch: Partial<TriggerConfig>) => onChange(type, { ...config, ...patch })
  return (
    <Panel title="What starts it" icon={<StepIcon type="trigger" size={28} />} onClose={onClose}>
      <div className="flex flex-col gap-1.5">
        {TRIGGERS.map((t) => (
          <button
            key={t.type} aria-pressed={type === t.type} onClick={() => onChange(t.type, config)} className="cursor-pointer rounded-lg border p-2.5 text-left"
            style={{ background: type === t.type ? 'var(--w-infotint)' : 'var(--w-card)', borderColor: type === t.type ? '#2563eb' : 'var(--w-border)', color: 'var(--w-text)' }}
          >
            <span className="block text-[13px] font-semibold">{t.label}</span><span className="block text-[12px]" style={{ color: 'var(--w-muted)' }}>{t.sub}</span>
          </button>
        ))}
      </div>
      {type === 'stage' && (
        <Select label="Stage" value={config.stage ?? ''} onChange={(e) => put({ stage: (e.target.value || undefined) as StageKey })}>
          <option value="">Choose a stage</option>
          {STAGES.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </Select>
      )}
      {type === 'keyword' && (
        <>
          <Words value={config.keywords ?? []} onChange={(keywords) => put({ keywords })} />
          <Select label="Their message" value={config.match ?? 'contains'} onChange={(e) => put({ match: e.target.value as TriggerConfig['match'] })}>
            <option value="contains">has one of the words in it</option>
            <option value="exact">is exactly one of the words</option>
            <option value="starts_with">starts with one of the words</option>
          </Select>
        </>
      )}
      {type !== 'none' && (
        <div>
          <Label>Only if</Label>
          <Rules rules={config.rules ?? []} tags={tags} onChange={(rules) => put({ rules })} />
        </div>
      )}
    </Panel>
  )
}

/** Commas between the words. What is typed stays as typed until the field is left. */
function Words({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join(', '))
  return <Input label="Words, with commas between them" value={text} placeholder="kit, precio, catálogo" onChange={(e) => { setText(e.target.value); onChange([...new Set(e.target.value.split(',').map((w) => w.trim()).filter(Boolean))].slice(0, 30)) }} />
}

/* ------------------------------------------------------------------ */

export function StepPanel({ node, shared, typed, issues, onChange, onType, onRemove, onClose }: {
  node: FlowNode; shared: Shared; typed: Typed | undefined; issues: Issue[]
  onChange: (patch: NodeConfig) => void
  onType: (t: Typed | null) => void
  onRemove: () => void
  onClose: () => void
}) {
  const c = node.config
  const { nodes, tags, agents, samples, titleOf } = shared
  const mine = issues.filter((i) => i.key === node.key)
  return (
    <Panel title={actionOf(node.type)?.label ?? 'Step'} icon={<StepIcon type={node.type} size={28} />} onClose={onClose}>
      {mine.map((i) => <div key={i.message} className="rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>{i.message}</div>)}
      <Input label="Name of this step" value={c.title ?? ''} placeholder={titleOf({ ...node, config: { ...c, title: undefined } })} maxLength={60} onChange={(e) => onChange({ title: e.target.value || undefined })} />

      {node.type === 'template' && <MessageFields node={node} shared={shared} typed={typed} onChange={onChange} onType={onType} />}
      {(node.type === 'message' || node.type === 'email') && (
        <>
          {node.type === 'email' && <Input label="Subject" lang="es" value={c.subject ?? ''} onChange={(e) => onChange({ subject: e.target.value })} />}
          <TextField label="Text" value={c.body ?? ''} onChange={(body) => onChange({ body })} />
          <Bubble text={fillNamed(c.body ?? '', samples)} />
          {node.type === 'message' && <Hint>WhatsApp only lets it through within 24 hours after they wrote. For any other moment use “Send WhatsApp”.</Hint>}
        </>
      )}
      {node.type === 'buttons' && (
        <>
          <TextField label="Question" value={c.body ?? ''} onChange={(body) => onChange({ body })} />
          <div>
            <Label>Buttons</Label>
            <div className="flex flex-col gap-2">
              {(c.buttons ?? []).map((b, i) => (
                <div key={b.id} className="flex items-center gap-1.5">
                  <Input className="flex-1" aria-label={`Button ${i + 1}`} value={b.title} maxLength={20} onChange={(e) => onChange({ buttons: c.buttons!.map((x) => (x.id === b.id ? { ...x, title: e.target.value } : x)) })} />
                  <Cross label={`Remove button ${i + 1}`} onClick={() => onChange({ buttons: c.buttons!.filter((x) => x.id !== b.id) })} />
                </div>
              ))}
              {(c.buttons ?? []).length < 3 && <TextButton onClick={() => onChange({ buttons: [...(c.buttons ?? []), { id: newKey(), title: '' }] })}>+ Add a button</TextButton>}
            </div>
          </div>
          <Hint>Each button gets its own way in the drawing. “Another answer” is for anything else they write.</Hint>
        </>
      )}
      {isMessage(node.type) && !shared.chat && (
        <div className="flex flex-col gap-3 border-t pt-4" style={{ borderColor: 'var(--w-border)' }}>
          <Toggle checked={!!c.nudge} onChange={(nudge) => onChange({ nudge: nudge || undefined })} label="Only if they have not answered" sub="A reminder. It is dropped as soon as they write" />
          <Toggle checked={!!c.any_hour} onChange={(any_hour) => onChange({ any_hour: any_hour || undefined })} label="At any hour" sub="Off: between 09:00 and 20:00 in Spain" />
          <Toggle checked={!!c.optional} onChange={(optional) => onChange({ optional: optional || undefined })} label="Go on if it cannot be sent" sub="Off: the workflow ends for this lead" />
        </div>
      )}

      {node.type === 'wait' && (
        <>
          <div className="flex items-end gap-2">
            <Input className="w-[110px]" label="Wait" type="number" min={1} value={c.amount ?? ''} onChange={(e) => onChange({ amount: e.target.value === '' ? undefined : Number(e.target.value) })} />
            <Select className="flex-1" aria-label="Unit" value={c.unit ?? 'hours'} onChange={(e) => onChange({ unit: e.target.value as NodeConfig['unit'] })}>
              <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
            </Select>
          </div>
          <Toggle checked={c.until === 'reply'} onChange={(on) => onChange(on ? { until: 'reply' } : { until: 'time', next_reply: undefined })} label="Until they answer" sub="Two ways: one when they answer, one when the time is over" />
          <Hint>The clock is checked every 15 minutes.</Hint>
        </>
      )}
      {node.type === 'if' && <Branches branches={c.branches ?? []} tags={tags} onChange={(branches) => onChange({ branches })} />}
      {node.type === 'goto' && (
        <Select label="Continue at" value={c.next ?? ''} onChange={(e) => onChange({ next: e.target.value || undefined })}>
          <option value="">Choose a step</option>
          {nodes.filter((n) => n.key !== node.key && !['goto', 'end'].includes(n.type)).map((n, i) => <option key={n.key} value={n.key}>{i + 1}. {titleOf(n)}</option>)}
        </Select>
      )}
      {node.type === 'stage' && (
        <Select label="Stage" value={c.stage ?? ''} onChange={(e) => onChange({ stage: (e.target.value || undefined) as StageKey })}>
          <option value="">Choose a stage</option>
          {STAGES.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
        </Select>
      )}
      {node.type === 'tag' && (
        <>
          <Select label="What to do" value={c.remove ? 'remove' : 'add'} onChange={(e) => onChange({ remove: e.target.value === 'remove' || undefined })}>
            <option value="add">Add the tag</option><option value="remove">Remove the tag</option>
          </Select>
          <Select label="Tag" value={c.tag_id ?? (c.tag_name ? 'new' : '')} onChange={(e) => onChange(e.target.value === 'new' ? { tag_id: undefined, tag_name: c.tag_name ?? '' } : { tag_id: e.target.value || undefined, tag_name: tags.find((t) => t.id === e.target.value)?.name })}>
            <option value="">Choose a tag</option>
            {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            <option value="new">A new tag…</option>
          </Select>
          {!c.tag_id && c.tag_name !== undefined && <Input label="Name of the new tag" value={c.tag_name} maxLength={40} onChange={(e) => onChange({ tag_name: e.target.value })} />}
        </>
      )}
      {node.type === 'assign' && (
        <Select label="Who takes the chat" value={c.agent_id ?? ''} onChange={(e) => onChange({ agent_id: e.target.value || undefined })}>
          <option value="">You</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
      )}
      {node.type === 'notify' && <TextField label="What the bell says" value={c.text ?? ''} lang="en" onChange={(text) => onChange({ text })} />}
      {node.type === 'ai' && (
        <Select label="The AI agent in this chat" value={c.on ? 'on' : 'off'} onChange={(e) => onChange({ on: e.target.value === 'on' })}>
          <option value="off">Off: people answer</option><option value="on">On: it may answer again</option>
        </Select>
      )}
      {node.type === 'end' && <Hint>Nothing more happens for this lead in this workflow.</Hint>}

      <div className="mt-auto border-t pt-4" style={{ borderColor: 'var(--w-border)' }}><Button variant="danger" size="sm" onClick={onRemove}>Delete this step</Button></div>
    </Panel>
  )
}

/* ------------------------------------------------------------------ */

function MessageFields({ node, shared, typed, onChange, onType }: { node: FlowNode; shared: Shared; typed?: Typed; onChange: (p: NodeConfig) => void; onType: (t: Typed | null) => void }) {
  const c = node.config
  const { templates, samples } = shared
  const row = templates.find((t) => t.name === c.template_name)
  const vars = row ? (c.vars?.length ? c.vars : templateVars(row.name, row.vars)) : []
  const stored: Typed = { text: row ? toNamed(row.body_text, vars) : '', category: row?.category ?? 'MARKETING', language: row?.language ?? 'es' }
  const now = typed ?? stored
  /** Blanks of a text from the Templates page that nobody has given a meaning yet. */
  const blanks = row && !typed ? countNumbers(row.body_text) : 0
  const open = blanks > templateVars(row?.name ?? '', row?.vars).length

  const put = (patch: Partial<Typed>) => {
    const next = { ...now, ...patch }
    onType(next.text === stored.text && next.category === stored.category && (row || !next.text) ? null : next)
  }
  const choices = templates.filter((t) => !isTeamTemplate(t.name) && t.name !== ALERT_TEMPLATE.name && !needsMore(t))

  return (
    <>
      <Select label="Message" value={c.template_name ?? ''} onChange={(e) => { onType(null); onChange({ template_name: e.target.value || undefined, template_language: templates.find((t) => t.name === e.target.value)?.language, previous: undefined, vars: undefined, key: undefined }) }}>
        <option value="">Write a new message</option>
        {row && needsMore(row) && <option value={row.name}>{templateTitle(row.name)}</option>}
        {choices.map((t) => <option key={t.name} value={t.name}>{templateTitle(t.name)}{t.status === 'APPROVED' ? '' : ` (${(TEMPLATE_LABEL[t.status] ?? t.status).toLowerCase()})`}</option>)}
      </Select>
      {row && !typed && (
        <div className="-mt-2 flex flex-wrap items-center gap-2">
          <Pill tone={TEMPLATE_TONE[row.status] ?? 'gray'}>{TEMPLATE_LABEL[row.status] ?? row.status}</Pill>
          {c.previous && row.status !== 'APPROVED' && <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>The old text goes out until then</span>}
          {row.status === 'REJECTED' && row.rejected_reason && row.rejected_reason !== 'NONE' && <span className="text-[12px]" style={{ color: 'var(--w-error-text)' }}>{row.rejected_reason}</span>}
        </div>
      )}
      <TextField label="Text" value={now.text} max={1024} onChange={(text) => put({ text })} />
      {open && (
        <div className="flex flex-col gap-2">
          <Label>What the blanks stand for</Label>
          {Array.from({ length: blanks }, (_, i) => (
            <Select key={i} label={`{{${i + 1}}}`} value={vars[i] ?? ''} onChange={(e) => onChange({ vars: Array.from({ length: blanks }, (_x, j) => (j === i ? e.target.value : vars[j] ?? '')) })}>
              <option value="">Choose</option>
              {VAR_KEYS.map((k) => <option key={k} value={k}>{VARS[k].label}</option>)}
            </Select>
          ))}
        </div>
      )}
      <Bubble text={fillNamed(now.text, samples)} />
      {typed && <Hint>{row?.status === 'APPROVED' ? 'Saved as a new version. The approved text stays in use until Meta approves the new one.' : 'Saved together with the workflow. Then Meta has to approve it.'}</Hint>}
      {(!row || typed) && (
        <div className="grid grid-cols-2 gap-2">
          <Select label="Kind, for Meta" value={now.category} onChange={(e) => put({ category: e.target.value })}>
            <option value="UTILITY">Service</option><option value="MARKETING">Marketing</option>
          </Select>
          {!row && (
            <Select label="Language" value={now.language} onChange={(e) => put({ language: e.target.value })}>
              {[['es', 'Spanish'], ['en', 'English'], ['pt_PT', 'Portuguese'], ['it', 'Italian'], ['fr', 'French'], ['de', 'German']].map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          )}
        </div>
      )}
      <Input label="Subject, when it goes by email" lang="es" value={c.subject ?? ''} onChange={(e) => onChange({ subject: e.target.value || undefined })} />
    </>
  )
}

/** A text with buttons that put in a blank where the cursor is. */
function TextField({ label, value, onChange, max, lang = 'es' }: { label: string; value: string; onChange: (v: string) => void; max?: number; lang?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  function insert(k: VarKey) {
    const el = box.current?.querySelector('textarea')
    const at = el?.selectionStart ?? value.length
    const blank = `{{${k}}}`
    onChange(value.slice(0, at) + blank + value.slice(el?.selectionEnd ?? at))
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + blank.length, at + blank.length) })
  }
  return (
    <div ref={box}>
      <Textarea label={label} counter={max ? `${value.length}/${max}` : undefined} rows={6} lang={lang} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {(more ? VAR_KEYS : VAR_KEYS.slice(0, 3)).map((k) => (
          <button key={k} type="button" onClick={() => insert(k)} className="cursor-pointer rounded-md border px-2 py-[3px] text-[11.5px]" style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)', color: 'var(--w-text)', minHeight: 28 }}>+ {VARS[k].label}</button>
        ))}
        <TextButton onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</TextButton>
      </div>
    </div>
  )
}

/** The message as the customer sees it, and what it says for a team that does not read the language. */
export function Bubble({ text }: { text: string }) {
  const toast = useToast()
  const [said, setSaid] = useState<{ of: string; meaning: string } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!text.trim()) return null
  async function explain() {
    setBusy(true)
    try {
      setSaid({ of: text, meaning: (await call('/api/conversations/workflow/explain', 'POST', { text })).meaning })
    } catch (e: any) {
      toast(e.message, 'red')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div lang="es" className="whitespace-pre-wrap rounded-lg px-3 py-2.5 text-[13px] leading-relaxed" style={{ background: 'var(--w-bubble-out)', color: 'var(--w-bubble-text)' }}>{text}</div>
      {said?.of === text ? <div className="text-[12.5px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>{said.meaning}</div> : <TextButton disabled={busy} onClick={explain}>{busy ? 'Reading what it says…' : 'What does it say?'}</TextButton>}
    </div>
  )
}

function Branches({ branches, tags, onChange }: { branches: Branch[]; tags: Shared['tags']; onChange: (b: Branch[]) => void }) {
  const put = (id: string, patch: Partial<Branch>) => onChange(branches.map((b) => (b.id === id ? { ...b, ...patch } : b)))
  return (
    <>
      <Hint>The first branch that fits is taken. Who fits none goes the way of “Everybody else”.</Hint>
      {branches.map((b, i) => (
        <div key={b.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--w-border)' }}>
          <div className="mb-2.5 flex items-end gap-1.5">
            <Input className="flex-1" label={`Branch ${i + 1}`} value={b.name} maxLength={40} onChange={(e) => put(b.id, { name: e.target.value })} />
            {branches.length > 1 && <Cross label={`Remove branch ${b.name}`} onClick={() => onChange(branches.filter((x) => x.id !== b.id))} />}
          </div>
          {b.rules.length > 1 && (
            <Select className="mb-2" aria-label="How the conditions count" value={b.any ? 'any' : 'all'} onChange={(e) => put(b.id, { any: e.target.value === 'any' || undefined })}>
              <option value="all">All conditions must fit</option><option value="any">One condition is enough</option>
            </Select>
          )}
          <Rules rules={b.rules} tags={tags} onChange={(rules) => put(b.id, { rules })} />
        </div>
      ))}
      <TextButton onClick={() => onChange([...branches, { id: newKey(), name: `Branch ${branches.length + 1}`, rules: [{ field: 'segment', values: [] }] }])}>+ Add a branch</TextButton>
    </>
  )
}

const Label = ({ children }: { children: React.ReactNode }) => <div className="mb-1.5 text-[12.5px] font-semibold">{children}</div>
const Hint = ({ children }: { children: React.ReactNode }) => <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>{children}</p>
const Cross = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button aria-label={label} onClick={onClick} className="w-icon-btn flex cursor-pointer items-center border-0 bg-transparent p-2" style={{ color: 'var(--w-muted)' }}><IconX size={15} /></button>
)
