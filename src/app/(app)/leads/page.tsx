'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Button, Card, EmptyState, ErrorState, Input, Page, PageHeader, Pill, Select, Table, TableSkeleton, Td, Th, ToastProvider, relTime,
  type PillTone,
} from '@/components/ui'
import { SEGMENT_LABEL, STAGES, stageDef, type Segment, type StageKey } from '@/lib/b2b/facts'
import { formatPhone } from '@/lib/phone'
import { LeadPanel } from './LeadPanel'
import { SetupTab } from './SetupTab'

export default function LeadsPage() {
  return (
    <ToastProvider>
      <Suspense>
        <LeadsScreen />
      </Suspense>
    </ToastProvider>
  )
}

const STAGE_TONE: Partial<Record<StageKey, PillTone>> = {
  nuevo: 'blue', contactado: 'blue', activo: 'green', primer_pedido: 'green', no_cualificado: 'gray', sin_respuesta: 'gray',
}

function LeadsScreen() {
  const router = useRouter()
  const params = useSearchParams()
  const tab = params.get('tab') === 'setup' ? 'setup' : 'leads'
  const openId = params.get('id')

  const [leads, setLeads] = useState<any[] | null>(null)
  const [error, setError] = useState('')
  const [stage, setStage] = useState('')
  const [segment, setSegment] = useState('')
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/b2b/leads', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setLeads(json.leads)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const go = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(next)) v ? q.set(k, v) : q.delete(k)
    router.replace(`/leads${q.size ? `?${q}` : ''}`)
  }

  const waiting = leads?.filter((l) => l.verification === 'requested').length ?? 0
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const digits = search.replace(/\D/g, '')
    return leads?.filter(
      (l) =>
        (!stage || (stage === 'verify' ? l.verification === 'requested' : l.stage === stage)) &&
        (!segment || l.segment === segment) &&
        (!needle ||
          [l.business_name, l.contacts?.name, l.postal_code].some((v) => v?.toLowerCase().includes(needle)) ||
          (digits.length >= 3 && l.contacts?.phone?.includes(digits)))
    )
  }, [leads, stage, segment, search])

  return (
    <Page>
      <PageHeader
        title="B2B leads"
        subtitle="Salons, shops and distributors, from the first message to the first order"
        actions={
          <>
            <Button variant={tab === 'leads' ? 'primary' : 'secondary'} onClick={() => go({ tab: null })}>Leads</Button>
            <Button variant={tab === 'setup' ? 'primary' : 'secondary'} onClick={() => go({ tab: 'setup', id: null })}>Setup</Button>
          </>
        }
      />

      {tab === 'setup' ? (
        <SetupTab />
      ) : (
        <>
          {waiting > 0 && stage !== 'verify' && (
            <Card className="mb-3.5" padding={14} style={{ background: 'var(--w-ambertint)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <span>
                  <b>{waiting}</b> {waiting === 1 ? 'business is' : 'businesses are'} waiting for you to verify.
                </span>
                <Button size="sm" onClick={() => setStage('verify')}>Show</Button>
              </div>
            </Card>
          )}

          <div className="mb-3.5 flex flex-wrap items-end gap-2.5">
            <Input className="min-w-[260px] flex-1" placeholder="Search business, name, phone or postal code" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search leads" />
            <Select className="min-w-[140px] flex-1 sm:max-w-[190px]" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage">
              <option value="">All stages</option>
              <option value="verify">Waiting for verification</option>
              {STAGES.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </Select>
            <Select className="min-w-[140px] flex-1 sm:max-w-[170px]" value={segment} onChange={(e) => setSegment(e.target.value)} aria-label="Type">
              <option value="">All types</option>
              {Object.entries(SEGMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </div>

          {error && <ErrorState error={error} onRetry={load} />}
          {!error && !leads && <TableSkeleton rows={6} cols={6} />}
          {leads && shown?.length === 0 && (
            <EmptyState
              title={leads.length ? 'No lead matches this filter' : 'No leads yet'}
              body={leads.length ? undefined : 'They arrive here by themselves once the Meta form is connected in Setup, or when a business writes on WhatsApp.'}
            />
          )}
          {!!shown?.length && (
            <Card padding={0}>
              <Table minWidth={820}>
                <thead>
                  <tr>
                    <Th>Business</Th><Th>Type</Th><Th>Postal code</Th><Th>Stage</Th><Th>Verification</Th><Th>Source</Th><Th align="right">Arrived</Th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id} className="cursor-pointer" onClick={() => go({ id: l.id })}>
                      <Td>
                        <button className="cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] font-semibold" onClick={() => go({ id: l.id })}>
                          {l.business_name || l.contacts?.name || (l.contacts?.phone ? formatPhone(l.contacts.phone) : 'No name')}
                        </button>
                        <div className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                          {[l.business_name && l.contacts?.name, l.contacts?.phone && formatPhone(l.contacts.phone)].filter(Boolean).join(' · ') || 'No phone'}
                        </div>
                      </Td>
                      <Td>{l.segment ? SEGMENT_LABEL[l.segment as Segment] : '—'}</Td>
                      <Td>{l.postal_code ?? '—'} {l.zone_status === 'taken' && <Pill tone="amber">Map place taken</Pill>}</Td>
                      <Td><Pill tone={STAGE_TONE[l.stage as StageKey] ?? 'amber'}>{stageDef(l.stage).name}</Pill></Td>
                      <Td>
                        {l.verification === 'requested' ? <Pill tone="amber">Check now</Pill>
                          : l.verification === 'approved' ? <Pill tone="green">Verified</Pill>
                          : l.verification === 'rejected' ? <Pill>Rejected</Pill> : '—'}
                      </Td>
                      <Td style={{ color: 'var(--w-muted)', fontSize: 12 }}>
                        {l.is_test ? <Pill tone="blue">Test</Pill> : l.campaign_name || l.form_name || (l.source === 'whatsapp' ? 'WhatsApp' : 'Meta form')}
                      </Td>
                      <Td align="right" style={{ color: 'var(--w-muted)', fontSize: 12 }}>{relTime(l.created_at)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
          {openId && <LeadPanel key={openId} id={openId} onClose={() => go({ id: null })} onChanged={load} />}
        </>
      )}
    </Page>
  )
}
