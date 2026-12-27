'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button, Card, EmptyState, ErrorState, Pill, Table, TableSkeleton, Td, Th, dateTime, useAsk, useToast, type PillTone } from '@/components/ui'
import { contactAddress, contactLabel } from '@/lib/phone'
import type { FlowNode } from '@/lib/workflows/model'
import { call } from '../parts'

const RUN: Record<string, [string, PillTone]> = {
  active: ['In it now', 'blue'], completed: ['Finished', 'green'], stopped: ['Stopped', 'gray'], abandoned: ['Stopped', 'gray'], failed: ['Failed', 'red'],
}
const EVENT: Record<string, [string, PillTone]> = {
  ok: ['Done', 'green'], waiting: ['Waiting', 'blue'], skipped: ['Skipped', 'gray'], branch: ['Way taken', 'gray'], error: ['Problem', 'red'],
  done: ['Finished', 'green'], stopped: ['Stopped', 'gray'], failed: ['Failed', 'red'],
}

/** "Enrollment history" and "Execution logs". */
export function History({ id, show, nodes, titleOf, onChanged }: { id: string; show: 'runs' | 'events'; nodes: FlowNode[]; titleOf: (n: FlowNode) => string; onChanged: () => void }) {
  const toast = useToast()
  const ask = useAsk()
  const [data, setData] = useState<{ runs: any[]; events: any[] } | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      setData(await call(`/api/flows/${id}/runs`))
    } catch (e: any) {
      setError(e.message)
    }
  }, [id])
  useEffect(() => { load() }, [load])

  async function takeOut(run: any) {
    if ((await ask({ title: 'Take this lead out?', body: 'A message that still waits is cancelled. The lead does not go through this workflow again.', yes: 'Take out', danger: true })) === null) return
    try {
      await call(`/api/flows/${id}/runs`, 'POST', { run_id: run.id })
      toast('Taken out')
      onChanged()
    } catch (e: any) {
      toast(e.message, 'red')
    }
    load()
  }

  const step = (key: string | null) => {
    const node = nodes.find((n) => n.key === key)
    return node ? titleOf(node) : ''
  }
  const name = (r: any) => r.b2b_leads?.business_name || contactLabel(r.contacts)

  if (error) return <Box><ErrorState error={error} onRetry={load} /></Box>
  if (!data) return <Box><Card padding={0}><TableSkeleton rows={6} cols={4} /></Card></Box>
  const rows = data[show]
  return (
    <Box>
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{show === 'runs' ? 'The last 100 leads that came in' : 'The last 200 things that happened'}</span>
        <Button size="sm" onClick={load}>Refresh</Button>
      </div>
      <Card padding={0}>
        {!rows.length ? <EmptyState title="Nobody yet" body="As soon as a lead starts this workflow you see it here." /> : show === 'runs' ? (
          <Table minWidth={720}>
            <thead><tr><Th>Lead</Th><Th>Status</Th><Th>Step</Th><Th>Came in</Th><Th>Next check</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td>
                    {r.lead_id ? <Link href={`/leads?id=${r.lead_id}`} className="font-semibold no-underline" style={{ color: 'var(--w-text)' }}>{name(r)}</Link> : <span className="font-semibold">{name(r)}</span>}
                    <span className="block text-[12px]" style={{ color: 'var(--w-muted)' }}>{contactAddress(r.contacts)}</span>
                  </Td>
                  <Td><Pill tone={RUN[r.status]?.[1] ?? 'gray'}>{RUN[r.status]?.[0] ?? r.status}</Pill>{r.context?.reason && <span className="mt-1 block text-[12px] first-letter:uppercase" style={{ color: 'var(--w-muted)' }}>{r.context.reason}</span>}</Td>
                  <Td>{r.status === 'completed' ? '' : step(r.current_node)}</Td>
                  <Td>{dateTime(r.started_at)}</Td>
                  <Td>{r.status !== 'active' ? '' : r.resume_after ? dateTime(r.resume_after) : 'When the message is sent'}</Td>
                  <Td align="right">{r.status === 'active' && <Button size="sm" onClick={() => takeOut(r)}>Take out</Button>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <Table minWidth={680}>
            <thead><tr><Th>When</Th><Th>Lead</Th><Th>Step</Th><Th>What happened</Th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <Td className="whitespace-nowrap">{dateTime(e.created_at)}</Td>
                  <Td>{contactLabel(e.contacts)}</Td>
                  <Td>{step(e.node_key)}</Td>
                  <Td><Pill tone={EVENT[e.status]?.[1] ?? 'gray'}>{EVENT[e.status]?.[0] ?? e.status}</Pill>{e.detail && <span className="ml-2 inline-block first-letter:uppercase" style={{ color: 'var(--w-muted)' }}>{e.detail}</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </Box>
  )
}

const Box = ({ children }: { children: React.ReactNode }) => <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 max-[900px]:px-3.5" style={{ background: 'var(--w-canvas)' }}>{children}</div>
