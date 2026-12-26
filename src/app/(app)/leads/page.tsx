'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Button, Card, EmptyState, ErrorState, Input, Page, PageHeader, Pill, Select, Table, TableSkeleton, Td, Th, ToastProvider, relTime,
} from '@/components/ui'
import { LEAD_SOURCE, SEGMENT_LABEL, STAGES, STAGE_TONE, stageDef, type Segment, type StageKey } from '@/lib/b2b/facts'
import { contactAddress, contactLabel } from '@/lib/phone'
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

const name = (l: any) => l.business_name || contactLabel(l.contacts)
const toVerify = (l: any) => l.verification === 'requested' && !l.closed_at && !l.verified_at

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

  const waiting = leads?.filter(toVerify).length ?? 0
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const digits = search.replace(/\D/g, '')
    return leads?.filter(
      (l) =>
        (!stage || (stage === 'verify' ? toVerify(l) : l.stage === stage)) &&
        (!segment || l.segment === segment) &&
        (!needle ||
          [l.business_name, l.contacts?.name, l.contacts?.email, l.postal_code].some((v) => v?.toLowerCase().includes(needle)) ||
          (digits.length >= 3 && l.contacts?.phone?.includes(digits)))
    ).sort((a, b) => Number(toVerify(b)) - Number(toVerify(a)))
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
            <Input className="min-w-[260px] flex-1" placeholder="Search business, name, phone, email or postal code" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search leads" />
            <Select className="min-w-[140px] flex-1 sm:max-w-[190px]" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage">
              <option value="">All stages</option>
              <option value="verify">Waiting for you to verify</option>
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
            <>
            {/* On a phone a table hides its last columns; one card says it all. */}
            <div data-r="mobileonly" className="hidden flex-col gap-2.5">
              {shown.map((l) => (
                <button key={l.id} onClick={() => go({ id: l.id })} className="w-full cursor-pointer rounded-xl border px-3.5 py-3 text-left" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}>
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-[15px] font-semibold">{name(l)}</span>
                    <span className="shrink-0 pt-0.5 text-[12px]" style={{ color: 'var(--w-muted)' }}>{relTime(l.created_at)}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                    {[l.business_name && l.contacts?.name, l.segment && SEGMENT_LABEL[l.segment as Segment], l.postal_code].filter(Boolean).join(' · ') || contactAddress(l.contacts) || 'No details yet'}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-1.5">
                    <Pill tone={STAGE_TONE[l.stage as StageKey]}>{stageDef(l.stage).name}</Pill>
                    {toVerify(l) && <Pill tone="amber">Check now</Pill>}
                    {l.zone_status === 'taken' && <Pill>Area taken</Pill>}
                    {l.is_test && <Pill>Test</Pill>}
                  </span>
                </button>
              ))}
            </div>
            <div data-r="hide">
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
                          {name(l)}
                        </button>
                        <div className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                          {[l.business_name && l.contacts?.name, contactAddress(l.contacts)].filter(Boolean).join(' · ') || 'No phone or email'}
                        </div>
                      </Td>
                      <Td>{l.segment ? SEGMENT_LABEL[l.segment as Segment] : '—'}</Td>
                      <Td>{l.postal_code ?? '—'} {l.zone_status === 'taken' && <Pill>Area taken</Pill>}</Td>
                      <Td><Pill tone={STAGE_TONE[l.stage as StageKey]}>{stageDef(l.stage).name}</Pill></Td>
                      <Td>
                        {toVerify(l) ? <Pill tone="amber">Check now</Pill>
                          : l.verified_at ? <Pill tone="green">Verified</Pill>
                          : l.verification === 'rejected' ? <Pill>Rejected</Pill> : '—'}
                      </Td>
                      <Td style={{ color: 'var(--w-muted)', fontSize: 12 }}>
                        {l.is_test ? <Pill>Test</Pill> : l.campaign_name || l.form_name || (LEAD_SOURCE[l.source]?.short ?? 'Meta form')}
                      </Td>
                      <Td align="right" style={{ color: 'var(--w-muted)', fontSize: 12 }}>{relTime(l.created_at)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
            </div>
            </>
          )}
          {openId && <LeadPanel key={openId} id={openId} onClose={() => go({ id: null })} onChanged={load} />}
        </>
      )}
    </Page>
  )
}
