'use client'

import { useCallback, useEffect, useState } from 'react'
import { SEGMENT_LABEL, type Segment } from '@/lib/b2b/facts'
import type { ConsentBox } from '@/lib/b2b/form'
import type { ReadForm } from '@/lib/meta/form'
import { useCall } from '@/components/connect/parts'
import { Button, Pill, Select, Skeleton } from '@/components/ui'

type Answer = { forms: Array<{ id: string; name: string; status: string }>; chosen: ReadForm | null; problem: string | null }
const muted = { color: 'var(--w-muted)' }

/** Which form leads come from, and how Leadnest reads it. */
export function LeadForm({ chosenId, onChosen }: { chosenId: string | null; onChosen: () => void }) {
  const { busy, call, toast } = useCall()
  const [data, setData] = useState<Answer | null>(null)
  const [failed, setFailed] = useState('')
  const [pick, setPick] = useState('')

  const load = useCallback(async () => {
    setFailed('')
    try {
      const res = await fetch('/api/b2b/form', { cache: 'no-store' })
      const json = await res.json()
      if (res.ok) setData(json)
      else setFailed(json.error ?? 'The lead forms could not be loaded')
    } catch {
      setFailed('No connection. Try again.')
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  async function choose(id: string, uses?: Record<string, ConsentBox['use']>) {
    const r = await call('form', '/api/b2b/form', { method: 'POST', body: { id, uses } })
    if (!r) return
    setData(r)
    setPick('')
    toast('Saved')
    onChosen()
  }

  if (failed) return <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-[13px]" style={{ color: 'var(--w-error-text)' }}>{failed} <Button onClick={load}>Try again</Button></div>
  if (!data) return <div className="mt-3"><Skeleton h={64} /></div>

  const { chosen } = data
  const now = data.forms.find((f) => f.id === chosenId)
  return (
    <div className="mt-3 flex flex-col gap-3 text-[13px]">
      <div className="flex flex-wrap items-end gap-2">
        <Select className="min-w-[240px] flex-1" label="Lead form" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{chosenId ? `Now: ${now?.name ?? chosen?.name ?? chosenId}` : data.forms.length ? 'Choose' : 'The Page has no lead form yet'}</option>
          {data.forms.map((f) => <option key={f.id} value={f.id}>{f.name}{f.status && f.status !== 'ACTIVE' ? ` (${f.status.toLowerCase()})` : ''}</option>)}
        </Select>
        <Button disabled={!pick} loading={busy === 'form'} onClick={() => choose(pick)}>Use this form</Button>
      </div>
      {data.problem && <div style={{ color: 'var(--w-error-text)' }}>Meta does not show the chosen form: {data.problem}</div>}
      {chosen && (
        <div className="flex flex-col gap-3 rounded-lg px-3 py-3" style={{ background: 'var(--w-canvas)' }}>
          <div>
            <b>What each answer becomes</b>
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
              {chosen.answers.map((a) => (
                <li key={a.text} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{a.text}</span>
                  {a.becomes === 'closed' ? <Pill>Not a lead</Pill> : a.becomes ? <Pill tone="green">{SEGMENT_LABEL[a.becomes as Segment]}</Pill> : <Pill tone="red">Not recognised</Pill>}
                </li>
              ))}
            </ul>
            {chosen.missing.length > 0 && <div className="mt-1.5" style={{ color: 'var(--w-error-text)' }}>Not found in this form: {chosen.missing.join(', ')}.</div>}
          </div>
          <div className="flex flex-col gap-2.5">
            <b>Checkboxes</b>
            {!chosen.boxes.length && <div style={{ color: 'var(--w-error-text)' }}>Meta shows no checkbox in this form. Without one there is no permission, so nobody is messaged or called.</div>}
            {chosen.boxes.map((b) => (
              <div key={b.key} className="flex flex-wrap items-end justify-between gap-2">
                <span className="min-w-[200px] flex-1">
                  {b.text || b.key}
                  <span className="block text-[12px]" style={muted}>{b.required ? 'Required' : 'Optional'}</span>
                </span>
                <Select className="w-full sm:w-[230px]" label="Gives permission for" value={b.use ?? ''} disabled={!!busy} onChange={(e) => choose(chosen.id, { ...Object.fromEntries(chosen.boxes.map((x) => [x.key, x.use])), [b.key]: (e.target.value || null) as ConsentBox['use'] })}>
                  <option value="">Nothing</option>
                  <option value="contact">WhatsApp and email</option>
                  {!b.required && <option value="call">Phone calls, also by AI</option>}
                </Select>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="text-[12px]" style={muted}>A published form cannot be changed at Meta, only copied. When the campaign gets a new form, choose it here.</div>
    </div>
  )
}
