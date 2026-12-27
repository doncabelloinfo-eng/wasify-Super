'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Card, EmptyState, ErrorState, Input, Modal, Page, PageHeader, Pill, TableSkeleton, ToastProvider, num, relTime, useAsk, useToast } from '@/components/ui'
import { IconFlows, IconPlus } from '@/components/icons'
import { describeTrigger, STATUS_LABEL, type FlowStatus, type TriggerConfig } from '@/lib/workflows/model'
import { call, DotMenu, STATUS_TONE } from './parts'

type Row = {
  id: string; name: string; description: string | null; status: FlowStatus; trigger_type: string; trigger_config: TriggerConfig
  entered: number; active: number; waiting: number; steps: number; issues: number; updated_at: string
}
type Ready = { id: string; group: string; name: string; about: string; have: boolean }

export default function WorkflowsPage() {
  return (
    <ToastProvider>
      <WorkflowsScreen />
    </ToastProvider>
  )
}

const COLUMNS = 'minmax(260px, 2.4fr) 130px 110px 110px 120px 100px 44px'

function WorkflowsScreen() {
  const router = useRouter()
  const toast = useToast()
  const ask = useAsk()
  const file = useRef<HTMLInputElement>(null)
  const [data, setData] = useState<{ flows: Row[]; ready: Ready[] } | null>(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [gallery, setGallery] = useState(false)
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      setData(await call('/api/flows'))
    } catch (e: any) {
      setError(e.message)
    }
  }, [])
  useEffect(() => { load() }, [load])

  /** Make one or more, then open it or show the list. */
  async function add(key: string, body: unknown, open = false) {
    setBusy(key)
    try {
      const { added } = await call('/api/flows', 'POST', body)
      if (open && added.length === 1) return router.push(`/flows/${added[0].id}`)
      toast(added.length === 1 ? `“${added[0].name}” added` : `${added.length} workflows added`)
      setGallery(false)
      await load()
    } catch (e: any) {
      toast(e.message, 'red')
    } finally {
      setBusy('')
    }
  }

  async function create() {
    const name = await ask({ title: 'Create a workflow', yes: 'Create', field: { label: 'Name' } })
    if (name) await add('new', { name }, true)
  }

  async function save(url: string, name: string) {
    try {
      const blob = new Blob([JSON.stringify(await call(url), null, 2)], { type: 'application/json' })
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.json` })
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    } catch (e: any) {
      toast(e.message, 'red')
    }
  }

  async function read(chosen: File | undefined) {
    if (!chosen) return
    let content: unknown
    try {
      content = JSON.parse(await chosen.text())
    } catch {
      return toast('That is not a workflow file from this app', 'red')
    }
    await add('file', { file: content })
  }

  async function remove(f: Row) {
    const people = f.active === 1 ? 'One lead is in it now and is taken out. ' : f.active ? `${f.active} leads are in it now and are taken out. ` : ''
    const yes = await ask({ title: `Delete “${f.name}”?`, body: `${people}Its history goes too. The message texts stay in Templates. This cannot be undone.`, yes: 'Delete', danger: true })
    if (yes === null) return
    try {
      await call(`/api/flows/${f.id}`, 'DELETE')
      toast('Deleted')
    } catch (e: any) {
      toast(e.message, 'red')
    }
    load()
  }

  const shown = data?.flows.filter((f) => f.name.toLowerCase().includes(search.trim().toLowerCase())) ?? []
  const missing = data?.ready.filter((r) => r.group === 'Lead journey' && !r.have) ?? []

  return (
    <Page>
      <PageHeader
        title="Workflows" subtitle="What happens by itself when a lead arrives, moves on, orders or writes"
        actions={
          <>
            {!!data?.flows.length && <Button onClick={() => save('/api/flows/export', 'workflows')}>Export</Button>}
            <Button loading={busy === 'file'} onClick={() => file.current?.click()}>Import</Button>
            <Button onClick={() => setGallery(true)}>Ready-made</Button>
            <Button variant="primary" loading={busy === 'new'} onClick={create}><IconPlus size={14} /> Create workflow</Button>
            <input ref={file} type="file" accept="application/json,.json" className="hidden" aria-label="Workflow file" onChange={(e) => { read(e.target.files?.[0]); e.target.value = '' }} />
          </>
        }
      />
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !data && <Card padding={0}><TableSkeleton rows={6} cols={5} /></Card>}
      {data && !data.flows.length && (
        <Card>
          <EmptyState
            icon={<IconFlows size={30} />} title="No workflows yet" body="Start with the ready-made lead journey: welcome, reminders, kit, first order and reorder. Every message waits for your yes until you switch a workflow to Live."
            action={<Button variant="primary" loading={busy === 'all'} onClick={() => add('all', { ready: missing.map((r) => r.id) })}>Add the lead journey</Button>}
          />
        </Card>
      )}
      {data && data.flows.length > 0 && (
        <>
          <Input className="mb-3 max-w-[320px]" aria-label="Search workflows" placeholder="Search workflows" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Card padding={0}>
            <div className="hidden items-center gap-3 px-4 py-2.5 text-[11.5px] font-semibold uppercase tracking-[.04em] min-[901px]:grid" style={{ gridTemplateColumns: COLUMNS, color: 'var(--w-muted)', borderBottom: '1px solid var(--w-border)' }}>
              <span>Name</span><span>Status</span><span className="text-right">Total enrolled</span><span className="text-right">Active now</span><span className="text-right">Waits for you</span><span className="text-right">Updated</span><span />
            </div>
            {shown.map((f) => (
              <div
                key={f.id} className="cursor-pointer px-4 py-3 text-[13px] min-[901px]:grid min-[901px]:items-center min-[901px]:gap-3" style={{ gridTemplateColumns: COLUMNS, borderBottom: '1px solid var(--w-border)' }}
                onClick={() => router.push(`/flows/${f.id}`)}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <a href={`/flows/${f.id}`} onClick={(e) => { if (!e.ctrlKey && !e.metaKey) e.preventDefault() }} className="block text-[13.5px] font-semibold no-underline" style={{ color: 'var(--w-text)' }}>{f.name}</a>
                    <span className="block text-[12px]" style={{ color: 'var(--w-muted)' }}>{describeTrigger(f.trigger_type, f.trigger_config)} · {f.steps} {f.steps === 1 ? 'step' : 'steps'}</span>
                    {f.issues > 0 && <span className="block text-[12px]" style={{ color: 'var(--w-amber-text)' }}>{f.issues} {f.issues === 1 ? 'thing' : 'things'} to finish</span>}
                  </div>
                  <span className="min-[901px]:hidden"><Options f={f} /></span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 min-[901px]:mt-0">
                  <Pill tone={STATUS_TONE[f.status]}>{STATUS_LABEL[f.status] ?? f.status}</Pill>
                  <span className="text-[12px] min-[901px]:hidden" style={{ color: 'var(--w-muted)' }}>{num(f.entered)} enrolled · {num(f.active)} now{f.waiting > 0 && ` · ${num(f.waiting)} wait for you`}</span>
                </div>
                <span className="hidden text-right min-[901px]:block">{num(f.entered)}</span>
                <span className="hidden text-right min-[901px]:block">{num(f.active)}</span>
                <span className="hidden text-right min-[901px]:block">{f.waiting ? <b style={{ color: 'var(--w-amber-text)' }}>{num(f.waiting)}</b> : '0'}</span>
                <span className="hidden text-right min-[901px]:block" style={{ color: 'var(--w-muted)' }}>{relTime(f.updated_at)}</span>
                <span className="hidden justify-end min-[901px]:flex"><Options f={f} /></span>
              </div>
            ))}
            {!shown.length && <div className="px-4 py-8 text-center text-[13px]" style={{ color: 'var(--w-muted)' }}>No workflow has “{search}” in its name.</div>}
          </Card>
          <p className="mt-3 text-[12px]" style={{ color: 'var(--w-muted)' }}><b>Draft</b>: does nothing. <b>Ask me first</b>: runs, but every message waits in the lead until you press Send now. <b>Live</b>: sends by itself.</p>
        </>
      )}

      <Modal
        open={gallery} onClose={() => setGallery(false)} title="Ready-made workflows" width={640}
        footer={missing.length > 1 ? <Button variant="primary" loading={busy === 'all'} onClick={() => add('all', { ready: missing.map((r) => r.id) })}>Add the whole lead journey ({missing.length})</Button> : undefined}
      >
        <p className="mb-3 text-[13px]" style={{ color: 'var(--w-muted)' }}>You get your own copy and can change everything in it. The lead journey starts on “Ask me first”, so no message leaves without you.</p>
        {data?.ready.map((r, i) => (
          <div key={r.id}>
            {r.group !== data.ready[i - 1]?.group && <h3 className="mb-1 mt-3 text-[12px] font-semibold uppercase tracking-[.04em]" style={{ color: 'var(--w-muted)' }}>{r.group}</h3>}
            <div className="flex items-center gap-3 py-2.5" style={{ borderBottom: '1px solid var(--w-border)' }}>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold">{r.name}</div>
                <div className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{r.about}</div>
              </div>
              {r.have ? <Pill tone="green">Added</Pill> : <Button size="sm" loading={busy === r.id} onClick={() => add(r.id, { ready: r.id })}>Add</Button>}
            </div>
          </div>
        ))}
      </Modal>
    </Page>
  )

  function Options({ f }: { f: Row }) {
    return (
      <DotMenu
        label={`Options of ${f.name}`} items={[
          { label: 'Open', run: () => router.push(`/flows/${f.id}`) },
          { label: 'Make a copy', run: () => add('copy', { copy: f.id }) },
          { label: 'Export', run: () => save(`/api/flows/export?id=${f.id}`, f.name) },
          { label: 'Delete', run: () => remove(f), danger: true },
        ]}
      />
    )
  }
}
