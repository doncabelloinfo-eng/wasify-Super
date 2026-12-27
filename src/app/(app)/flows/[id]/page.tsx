'use client'

import { useParams, useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Card, CardTitle, ErrorState, Page, TableSkeleton, Toggle, ToastProvider, useAsk, useToast } from '@/components/ui'
import { IconChevronLeft } from '@/components/icons'
import { stageDef, STAGES } from '@/lib/b2b/facts'
import type { Offer } from '@/lib/b2b/offer'
import { library, nodeTitle, wordsOf } from '@/lib/workflows/message'
import {
  asTree, insertAt, isChat, newKey, newNode, problems, prune, removeStep, STATUS_LABEL, waitLabel, type Flow, type FlowNode, type FlowStatus,
  type NodeConfig,
} from '@/lib/workflows/model'
import { fillNamed, valuesFor, VARS } from '@/lib/workflows/vars'
import { call, Chip } from '../parts'
import { Canvas, type Picked } from './Canvas'
import { History } from './History'
import { AddPanel, StepPanel, TriggerPanel, type Shared, type Template, type Typed } from './Panel'
import { Tryout } from './Tryout'

type Draft = Pick<Flow, 'name' | 'trigger_type' | 'trigger_config' | 'nodes'>
type View = {
  flow: Flow & { version: number; description: string | null }
  templates: Template[]; tags: Shared['tags']; agents: Shared['agents']; offer: Offer
  standing: Record<string, number>; waiting: number; stopped?: number
}
const TABS = [['builder', 'Builder'], ['settings', 'Settings'], ['runs', 'Enrollment history'], ['events', 'Execution logs']] as const
const draftOf = (f: Flow): Draft => ({ name: f.name, trigger_type: f.trigger_type, trigger_config: f.trigger_config, nodes: asTree(f.nodes) })

export default function WorkflowPage() {
  return (
    <ToastProvider>
      <Builder />
    </ToastProvider>
  )
}

function Builder() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const toast = useToast()
  const ask = useAsk()
  const [view, setView] = useState<View | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saved, setSaved] = useState('')
  const [typed, setTyped] = useState<Record<string, Typed>>({})
  const [error, setError] = useState('')
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('builder')
  const [picked, setPicked] = useState<Picked>(null)
  const [trying, setTrying] = useState(false)
  const [busy, setBusy] = useState('')
  /** Undo and redo. Typing in one field counts as one change. */
  const [past, setPast] = useState<Draft[]>([])
  const [future, setFuture] = useState<Draft[]>([])
  const last = useRef({ what: '', at: 0 })

  const show = useCallback((json: View) => {
    const d = draftOf(json.flow)
    setView(json)
    setDraft(d)
    setSaved(JSON.stringify(d))
  }, [])
  const load = useCallback(async () => {
    setError('')
    try {
      show(await call(`/api/flows/${id}`))
    } catch (e: any) {
      setError(e.message)
    }
  }, [id, show])
  useEffect(() => { load() }, [load])

  const dirty = !!draft && (JSON.stringify(draft) !== saved || Object.keys(typed).length > 0)
  useEffect(() => {
    if (!dirty) return
    const stay = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', stay)
    return () => window.removeEventListener('beforeunload', stay)
  }, [dirty])

  const texts = useMemo(() => library(view?.templates), [view?.templates])
  const samples = useMemo(
    () => (view ? valuesFor({ business_name: VARS.business_name.sample, postal_code: VARS.postal_code.sample, tracking_url: VARS.tracking_link.sample }, VARS.first_name.sample, view.offer) : null),
    [view]
  )

  if (error) return <Page><ErrorState error={error} onRetry={load} /></Page>
  if (!view || !draft || !samples) return <Page><Card padding={0}><TableSkeleton rows={8} cols={4} /></Card></Page>

  const status = view.flow.status
  const chat = isChat(draft.trigger_type)
  const issues = problems(draft, view.templates, status === 'active').filter((i) => !(i.key && typed[i.key] && i.message === 'Choose or write the message'))
  const textOf = (n: FlowNode) => (typed[n.key] ? fillNamed(typed[n.key].text, samples) : wordsOf(n, texts, samples)?.text ?? '')
  const titleOf = (n: FlowNode) => nodeTitle(n)
  const tagName = (t: string) => view.tags.find((x) => x.id === t)?.name ?? 'a deleted tag'
  const lineOf = (n: FlowNode): string => {
    const c = n.config
    switch (n.type) {
      case 'template': case 'message': case 'email': case 'buttons': return textOf(n)
      case 'wait': return c.until === 'reply' ? `For an answer, ${waitLabel(c)} at most` : waitLabel(c)
      case 'if': return 'The first branch that fits is taken'
      case 'goto': { const to = draft.nodes.find((x) => x.key === c.next); return to ? `Continues at “${titleOf(to)}”` : '' }
      case 'stage': return c.stage ? stageDef(c.stage).name : ''
      case 'tag': return `${c.remove ? 'Remove' : 'Add'} ${c.tag_id ? tagName(c.tag_id) : c.tag_name ?? ''}`
      case 'assign': return view.agents.find((a) => a.id === c.agent_id)?.name ?? 'You'
      case 'notify': return c.text ?? ''
      case 'ai': return c.on ? 'On' : 'Off: people answer'
      default: return ''
    }
  }
  const shared: Shared = { nodes: draft.nodes, chat, templates: view.templates, tags: view.tags, agents: view.agents, offer: view.offer, samples, titleOf }

  function edit(patch: Partial<Draft>, what = '') {
    const now = Date.now()
    if (!what || what !== last.current.what || now - last.current.at > 1500) setPast((p) => [...p.slice(-49), draft!])
    last.current = { what, at: now }
    setFuture([])
    setDraft({ ...draft!, ...patch })
  }
  const step = (key: string, patch: NodeConfig, what?: string) =>
    edit({ nodes: prune(draft!.nodes.map((n) => (n.key === key ? { ...n, config: clean({ ...n.config, ...patch }) } : n))) }, what)
  function undo() {
    setFuture((f) => [draft!, ...f])
    setDraft(past[past.length - 1])
    setPast((p) => p.slice(0, -1))
    last.current.what = ''
  }
  function redo() {
    setPast((p) => [...p, draft!])
    setDraft(future[0])
    setFuture((f) => f.slice(1))
    last.current.what = ''
  }
  function remove(key: string) {
    edit({ nodes: removeStep(draft!.nodes, key) })
    setPicked(null)
  }
  function copy(key: string) {
    const node = draft!.nodes.find((n) => n.key === key)!
    const { next: _next, next_reply: _reply, key: _once, ...config } = node.config
    const twin: FlowNode = { key: newKey(), type: node.type, config }
    // A copy of a message is a new message, or the lead would count as having had it.
    edit({ nodes: insertAt(draft!.nodes, { from: key, exit: 'next' }, twin) })
    setPicked({ kind: 'step', key: twin.key })
  }

  /** The texts first, because a step names the template it uses. */
  async function save(to?: FlowStatus): Promise<boolean> {
    setBusy(to ? 'status' : 'save')
    try {
      let nodes = draft!.nodes
      const added: Template[] = []
      for (const [key, t] of Object.entries(typed)) {
        const node = nodes.find((n) => n.key === key)
        if (!node || !t.text.trim()) continue
        const { template, previous } = await call('/api/flows/text', 'POST', { name: node.config.template_name, title: node.config.title || `${draft!.name} ${nodes.indexOf(node) + 1}`, ...t })
        added.push(template)
        nodes = nodes.map((n) => (n.key === key ? { ...n, config: clean({ ...n.config, template_name: template.name, template_language: template.language, previous: previous ?? n.config.previous, vars: undefined }) } : n))
        // Kept even if the workflow itself is refused below: the text exists now.
        setView((v) => v && { ...v, templates: [...v.templates.filter((x) => x.name !== template.name), template] })
        setTyped(({ [key]: _done, ...rest }) => rest)
        setDraft((d) => d && { ...d, nodes })
      }
      const json: View = await call(`/api/flows/${id}`, 'PATCH', { ...draft, nodes, version: view!.flow.version, ...(to ? { status: to } : {}) })
      show(json)
      setTyped({})
      if (to) toast(to === 'draft' && json.stopped ? `Draft now. ${json.stopped} taken out.` : `${STATUS_LABEL[to]} now`)
      else toast('Saved')
      return true
    } catch (e: any) {
      toast(e.message, 'red')
      const at = e.issues?.[0]
      if (at) setPicked(at.key ? { kind: 'step', key: at.key } : /step/.test(at.message) ? null : { kind: 'trigger' })
      return false
    } finally {
      setBusy('')
    }
  }

  async function switchTo(to: FlowStatus) {
    if (to === status || busy) return
    const inside = Object.values(view!.standing).reduce((a, b) => a + b, 0)
    const q = to === 'active'
      ? { title: 'Switch to Live?', yes: 'Switch to Live', body: chat ? 'It answers by itself from now on, day and night.' : `From now on its messages go to real leads by themselves, without asking you.${view!.waiting ? ` The ${view!.waiting} that wait for you now stay waiting until you press Send now in the lead.` : ''}` }
      : to === 'review'
        ? { title: 'Switch to “Ask me first”?', yes: 'Switch', body: 'It runs for every lead, but each message waits in the lead until you press Send now.' }
        : { title: 'Switch it off?', yes: 'Switch off', danger: true, body: inside ? `${inside === 1 ? 'One lead is' : `${inside} leads are`} in it now and taken out. Messages that wait are cancelled.` : 'It does nothing for new leads until you switch it on again.' }
    if ((await ask(q)) !== null) await save(to)
  }

  async function leave() {
    if (dirty && (await ask({ title: 'Leave without saving?', body: 'What you changed in this workflow is not saved yet.', yes: 'Leave', danger: true })) === null) return
    router.push('/flows')
  }

  /** Texts of this workflow that Meta has never seen, or refused. */
  const unsent = [...new Map(draft.nodes.map((n) => view.templates.find((t) => t.name === n.config.template_name)).filter((t): t is Template => t?.status === 'DRAFT').map((t) => [t.id, t])).values()]
  async function sendToMeta() {
    const n = unsent.length
    if ((await ask({ title: `Send ${n === 1 ? 'this text' : `${n} texts`} to Meta?`, body: 'Meta reads it, which takes minutes to a day. Customers get nothing now. After that the text cannot be changed, only replaced by a new version.', yes: 'Send for approval' })) === null) return
    setBusy('meta')
    let bad = ''
    for (const t of unsent) {
      try {
        const { template } = await call(`/api/templates/${t.id}/submit`, 'POST')
        setView((v) => v && { ...v, templates: v.templates.map((x) => (x.id === template.id ? template : x)) })
      } catch (e: any) {
        bad = e.message
      }
    }
    setBusy('')
    if (bad) toast(bad, 'red')
    else toast('Sent to Meta for approval')
  }

  const selected = picked?.kind === 'step' ? draft.nodes.find((n) => n.key === picked.key) : null
  const states: FlowStatus[] = chat ? ['draft', 'active'] : ['draft', 'review', 'active']

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex items-center gap-2.5 px-4 py-2.5 max-[900px]:flex-wrap max-[900px]:px-3" style={{ background: 'var(--w-card)', borderBottom: '1px solid var(--w-border)' }}>
        <button onClick={leave} className="flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[13px] font-medium" style={{ color: 'var(--w-muted)' }}><IconChevronLeft size={16} /> Workflows</button>
        <input
          aria-label="Name of the workflow" value={draft.name} maxLength={120} onChange={(e) => edit({ name: e.target.value }, 'name')}
          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-center text-[14.5px] font-bold outline-none hover:border-[var(--w-border)] focus:border-[var(--w-border)] max-[900px]:order-last max-[900px]:basis-full max-[900px]:text-left"
        />
        <span className="flex items-center gap-1.5 max-[900px]:ml-auto">
          <Arrow label="Undo" disabled={!past.length} onClick={undo}>↶</Arrow>
          <Arrow label="Redo" disabled={!future.length} onClick={redo}>↷</Arrow>
          <Button variant={dirty ? 'primary' : 'secondary'} disabled={!dirty || !!busy} loading={busy === 'save'} onClick={() => save()}>{dirty ? 'Save' : 'Saved'}</Button>
        </span>
      </header>
      <div className="flex items-center gap-3 px-4 max-[900px]:flex-wrap max-[900px]:gap-y-1.5 max-[900px]:px-3 max-[900px]:pb-2" style={{ background: 'var(--w-card)', borderBottom: '1px solid var(--w-border)' }}>
        <nav className="flex min-w-0 flex-1 gap-4 overflow-x-auto max-[900px]:basis-full">
          {TABS.map(([key, label]) => (
            <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)} className="cursor-pointer whitespace-nowrap border-0 bg-transparent px-0 py-2.5 text-[13px] font-medium" style={{ color: tab === key ? 'var(--w-info-text)' : 'var(--w-muted)', boxShadow: tab === key ? 'inset 0 -2px 0 #2563eb' : 'none' }}>{label}</button>
          ))}
        </nav>
        <Button size="sm" onClick={() => setTrying(true)}>Test workflow</Button>
        <div role="group" aria-label="Status" className="flex overflow-hidden rounded-lg border" style={{ borderColor: 'var(--w-border)' }}>
          {states.map((s) => (
            <button
              key={s} aria-pressed={status === s} disabled={!!busy} onClick={() => switchTo(s)} className="cursor-pointer border-0 px-3 py-1.5 text-[12.5px] font-semibold"
              style={{ background: status !== s ? 'var(--w-card)' : s === 'active' ? 'var(--w-btn)' : s === 'review' ? 'var(--w-ambertint)' : 'var(--w-border)', color: status !== s ? 'var(--w-muted)' : s === 'active' ? '#fff' : s === 'review' ? 'var(--w-amber-text)' : 'var(--w-text)' }}
            >
              {STATUS_LABEL[s]}
            </button>
          ))}
        </div>
      </div>
      {unsent.length > 0 && tab === 'builder' && (
        <div className="flex flex-wrap items-center gap-2.5 px-4 py-2 text-[12.5px]" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>
          <span>{unsent.length === 1 ? 'One text is' : `${unsent.length} texts are`} not with Meta yet. Without approval it cannot go out.</span>
          <Button size="sm" disabled={!!busy || dirty} loading={busy === 'meta'} onClick={sendToMeta}>Send for approval</Button>
          {dirty && <span>Save first.</span>}
        </div>
      )}

      {tab === 'builder' && (
        <div className="flex min-h-0 flex-1">
          <Canvas
            trigger={{ type: draft.trigger_type, config: draft.trigger_config }} nodes={draft.nodes} picked={picked} issues={issues} standing={view.standing}
            titleOf={titleOf} lineOf={lineOf} tagName={tagName} onPick={setPicked} onRemove={remove} onCopy={copy}
          />
          {picked?.kind === 'trigger' && <TriggerPanel type={draft.trigger_type} config={draft.trigger_config} tags={view.tags} onChange={(trigger_type, trigger_config) => edit({ trigger_type, trigger_config }, 'trigger')} onClose={() => setPicked(null)} />}
          {picked?.kind === 'add' && (
            <AddPanel chat={chat} onClose={() => setPicked(null)} onAdd={(type) => {
              const node = newNode(type)
              edit({ nodes: insertAt(draft.nodes, picked.at, node) })
              setPicked({ kind: 'step', key: node.key })
            }} />
          )}
          {selected && (
            <StepPanel
              key={selected.key} node={selected} shared={shared} typed={typed[selected.key]} issues={issues}
              onChange={(patch) => step(selected.key, patch, `${selected.key}:${Object.keys(patch)}`)}
              onType={(t) => setTyped(({ [selected.key]: _old, ...rest }) => (t ? { ...rest, [selected.key]: t } : rest))}
              onRemove={() => remove(selected.key)} onClose={() => setPicked(null)}
            />
          )}
        </div>
      )}
      {tab === 'settings' && <Settings draft={draft} chat={chat} onChange={(trigger_config) => edit({ trigger_config })} />}
      {(tab === 'runs' || tab === 'events') && <History key={tab} id={id} show={tab} nodes={draft.nodes} titleOf={titleOf} onChanged={load} />}
      {trying && <Tryout flow={{ ...draft, id, status }} shared={shared} textOf={textOf} onClose={() => setTrying(false)} />}
    </div>
  )
}

/** A key without a value is not a setting. */
const clean = (c: NodeConfig): NodeConfig => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined))

function Settings({ draft, chat, onChange }: { draft: Draft; chat: boolean; onChange: (c: Flow['trigger_config']) => void }) {
  const c = draft.trigger_config
  const exits = c.exits ?? []
  const flip = (k: string) => onChange({ ...c, exits: exits.includes(k) ? exits.filter((x) => x !== k) : [...exits, k] })
  const start = c.stage ? STAGES.findIndex((s) => s.key === c.stage) : 0
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 max-[900px]:px-3.5" style={{ background: 'var(--w-canvas)' }}>
      <div className="flex max-w-[760px] flex-col gap-3.5">
        {chat ? <Card><CardTitle title="Stops early" sub="A chat workflow ends when its last step is done, or when you take the person out" /></Card> : (
          <>
            <Card>
              <CardTitle title="Stops early when the lead…" sub="What is still waiting is cancelled. Closing a lead or a STOP always ends it" />
              <div className="flex flex-wrap gap-1.5">
                {STAGES.filter((s, i) => i > start && !['no_cualificado', 'sin_respuesta'].includes(s.key)).map((s) => <Chip key={s.key} on={exits.includes(s.key)} onClick={() => flip(s.key)}>reaches {s.name}</Chip>)}
                <Chip on={exits.includes('account_open')} onClick={() => flip('account_open')}>gets its wholesale account</Chip>
                <Chip on={exits.includes('reply')} onClick={() => flip('reply')}>writes to us</Chip>
              </div>
              <p className="mb-0 mt-3 text-[12px]" style={{ color: 'var(--w-muted)' }}>A later stage counts too: with “reaches Verified” it also ends at Kit sent.</p>
            </Card>
            <Card>
              <CardTitle title="How often" />
              {draft.trigger_type === 'order_paid'
                ? <Toggle checked={!!c.restart} onChange={(restart) => onChange({ ...c, restart: restart || undefined })} label="Start again with every order" sub="The earlier round stops, so the waiting time counts from the newest order" />
                : <p className="m-0 text-[13px]">Every lead goes through it once.</p>}
            </Card>
          </>
        )}
      </div>
    </div>
  )
}

const Arrow = ({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button aria-label={label} title={label} disabled={disabled} onClick={onClick} className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-[17px] leading-none disabled:cursor-default disabled:opacity-35" style={{ color: 'var(--w-text)' }}>{children}</button>
)
