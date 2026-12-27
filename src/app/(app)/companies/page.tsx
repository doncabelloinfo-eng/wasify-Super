'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Button, Card, EmptyState, ErrorState, Input, Page, PageHeader, Pill, Select, Table, TableSkeleton, Td, Th, ToastProvider, money, relTime, shortDate,
} from '@/components/ui'
import type { Company } from '@/lib/b2b/companies'
import { SEGMENT_LABEL } from '@/lib/b2b/facts'
import { contactAddress } from '@/lib/phone'
import { CompanyPanel } from './CompanyPanel'

export default function CompaniesPage() {
  return (
    <ToastProvider>
      <Suspense>
        <CompaniesScreen />
      </Suspense>
    </ToastProvider>
  )
}

const SHOW: Record<string, [string, (c: Company) => boolean]> = {
  open: ['Can order', (c) => c.can_order],
  waiting: ['Waiting for approval', (c) => !c.can_order],
  never: ['Never ordered', (c) => c.can_order && c.orders === 0],
  ordered: ['Ordered before', (c) => c.orders > 0],
}
const place = (c: Company) => [c.city, c.province !== c.city && c.province].filter(Boolean).join(', ')
const lastOrder = (c: Company) => (c.last_order_at ? relTime(c.last_order_at) : c.orders ? 'Over 60 days ago' : 'Never')

function CompaniesScreen() {
  const router = useRouter()
  const params = useSearchParams()
  const openId = params.get('id')
  const [data, setData] = useState<{ connected: boolean; more?: boolean; companies: Company[] } | null>(null)
  const [error, setError] = useState('')
  const [show, setShow] = useState('')
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/companies', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const all = data?.companies
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const digits = search.replace(/\D/g, '')
    return all?.filter((c) =>
      (!show || SHOW[show][1](c)) &&
      (!needle || [c.name, c.person, c.email, c.city, c.province].some((v) => v?.toLowerCase().includes(needle)) || (digits.length >= 3 && c.phone?.includes(digits))))
  }, [all, show, search])

  const open = (id: string | null) => router.replace(`/companies${id ? `?id=${id}` : ''}`)
  const account = (c: Company) => (c.can_order ? <Pill tone="green">Can order</Pill> : <Pill tone="amber">Waiting for approval</Pill>)

  return (
    <Page>
      <PageHeader title="Companies" subtitle="The wholesale companies in Shopify, and what they ordered" />

      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !data && <TableSkeleton rows={6} cols={6} />}
      {data && !data.connected && (
        <EmptyState title="Shopify is not connected" body="The companies come straight from the shop." action={<Button variant="primary" onClick={() => router.push('/integrations')}>Open Integrations</Button>} />
      )}
      {data?.connected && all?.length === 0 && <EmptyState title="No companies yet" body="Every company in Shopify shows here by itself, also the ones made from a lead." />}

      {!!all?.length && (
        <>
          <div className="mb-3.5 flex flex-wrap items-end gap-2.5">
            <Input className="min-w-[240px] flex-1" placeholder="Search company, name, phone, email or city" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search companies" />
            <Select className="min-w-[180px] flex-1 sm:max-w-[250px]" value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show">
              <option value="">All companies ({all.length})</option>
              {Object.entries(SHOW).map(([key, [label, fits]]) => <option key={key} value={key}>{label} ({all.filter(fits).length})</option>)}
            </Select>
          </div>
          {data?.more && <p className="mb-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>These are the newest {all.length}. Older ones are in Shopify.</p>}
          {shown?.length === 0 && <EmptyState title="No company matches this filter" />}
        </>
      )}

      {!!shown?.length && (
        <>
          <div data-r="mobileonly" className="hidden flex-col gap-2.5">
            {shown.map((c) => (
              <button key={c.id} onClick={() => open(c.id)} className="w-full cursor-pointer rounded-xl border px-3.5 py-3 text-left" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}>
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-[15px] font-semibold">{c.name}</span>
                  <span className="shrink-0 pt-0.5 text-[13px] font-semibold">{c.orders ? money(c.spent, c.currency) : ''}</span>
                </span>
                <span className="mt-0.5 block truncate text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{[c.person, place(c)].filter(Boolean).join(' · ') || contactAddress(c)}</span>
                <span className="mt-2 flex flex-wrap items-center gap-1.5">
                  {account(c)}
                  <span className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{c.orders ? `${c.orders} ${c.orders === 1 ? 'order' : 'orders'}, last: ${lastOrder(c).toLowerCase()}` : 'Never ordered'}</span>
                </span>
              </button>
            ))}
          </div>
          <div data-r="hide">
            <Card padding={0}>
              <Table minWidth={820}>
                <thead>
                  <tr><Th>Company</Th><Th>Place</Th><Th>Type</Th><Th>Account</Th><Th align="right">Orders</Th><Th align="right">Spent</Th><Th align="right">Last order</Th><Th align="right">Since</Th></tr>
                </thead>
                <tbody>
                  {shown.map((c) => (
                    <tr key={c.id} className="cursor-pointer" onClick={() => open(c.id)}>
                      <Td>
                        <button className="cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] font-semibold" style={{ color: 'var(--w-text)' }} onClick={() => open(c.id)}>{c.name}</button>
                        <div className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>{[c.person, contactAddress(c)].filter(Boolean).join(' · ') || 'No phone or email'}</div>
                      </Td>
                      <Td>{place(c) || '—'}</Td>
                      <Td>{c.segment ? SEGMENT_LABEL[c.segment] : '—'}</Td>
                      <Td>{account(c)}</Td>
                      <Td align="right">{c.orders}</Td>
                      <Td align="right">{c.orders ? money(c.spent, c.currency) : '—'}</Td>
                      <Td align="right" style={{ color: 'var(--w-muted)', fontSize: 12 }}>{lastOrder(c)}</Td>
                      <Td align="right" style={{ color: 'var(--w-muted)', fontSize: 12, whiteSpace: 'nowrap' }}>{shortDate(c.since)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          </div>
        </>
      )}
      {openId && <CompanyPanel key={openId} id={openId} onClose={() => open(null)} />}
    </Page>
  )
}
