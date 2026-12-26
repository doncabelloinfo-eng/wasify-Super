'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button, Card, ErrorState, Input, Page, PageHeader, Pill, Select, dateTime, type PillTone } from '@/components/ui'
import { templateTitle } from '@/lib/b2b/facts'
import { SYSTEM_LABELS } from '@/lib/engines/timeline'

/**
 * Timeline — every automated send, one table: who, when, which system,
 * which template, and what happened to it. Built from messages +
 * broadcast_recipients; 3 days is only the default window.
 */

const SYSTEM_TONE: Record<string, PillTone> = { popup: 'green', recovery: 'amber', cod: 'blue', broadcast: 'blue' }
const STATUS_TONE: Record<string, PillTone> = { sent: 'blue', delivered: 'green', read: 'green', replied: 'green', failed: 'red', pending: 'amber' }
const STATUS: Record<string, string> = {
  sent: 'Sent', delivered: 'Delivered', read: 'Read', replied: 'Answered', failed: 'Not delivered', skipped: 'Not sent', pending: 'Waiting',
}

function dateInput(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86400_000)
  return d.toISOString().slice(0, 10)
}

export default function TimelinePage() {
  const [rows, setRows] = useState<any[]>([])
  const [contact, setContact] = useState<any>(null)
  const [shopifyPush, setShopifyPush] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [q, setQ] = useState('')
  const [system, setSystem] = useState('')
  const [status, setStatus] = useState('')
  const [fromDate, setFromDate] = useState(dateInput(3))
  const [toDate, setToDate] = useState(dateInput(0))
  const [contactId, setContactId] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      params.set('from', new Date(`${fromDate}T00:00:00`).toISOString())
      params.set('to', new Date(`${toDate}T23:59:59.999`).toISOString())
      if (q.trim()) params.set('q', q.trim())
      if (system) params.set('system', system)
      if (status) params.set('status', status)
      if (contactId) params.set('contact_id', contactId)
      const res = await fetch(`/api/timeline?${params}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setRows(json.rows ?? [])
      setContact(json.contact ?? null)
      setShopifyPush(json.shopify_push ?? null)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [q, system, status, fromDate, toDate, contactId])

  // Debounced: typing a number shouldn't fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(load, 350)
    return () => clearTimeout(t)
  }, [load])

  const pushBadge = (() => {
    if (!shopifyPush) return null
    if (shopifyPush.status === 'direct') return <Pill tone="green">Saved in Shopify</Pill>
    if (shopifyPush.status === 'done') return <Pill tone="green">Saved in Shopify</Pill>
    if (shopifyPush.status === 'pending') return <Pill tone="amber">Shopify: tries again every 15 minutes</Pill>
    return <Pill tone="red">Not saved in Shopify</Pill>
  })()

  return (
    <Page>
      <PageHeader
        title="Timeline"
        subtitle="Every automatic message: who got it, and what happened to it"
      />

      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      {/* Contact drill-down header */}
      {contactId && contact && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="text-[14px] font-bold">{contact.name || 'No name'}</div>
              <div className="text-[12.5px]" style={{ color: 'var(--w-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                {contact.phone}
              </div>
            </div>
            <Pill tone={contact.opt_in_status === 'opted_in' ? 'green' : contact.opt_in_status === 'opted_out' ? 'red' : 'gray'}>
              {contact.opt_in_status === 'opted_in' ? 'Agreed to messages' : contact.opt_in_status === 'opted_out' ? 'Said stop' : 'Not asked'}
            </Pill>
            {pushBadge}
            {shopifyPush?.status === 'failed' && shopifyPush.error && (
              <span className="text-[12px]" style={{ color: 'var(--w-error-text)' }}>{shopifyPush.error}</span>
            )}
            <div className="ml-auto">
              <Button variant="ghost" onClick={() => setContactId('')}>
                ← Show everyone
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Filters */}
      <Card className="mb-4">
        <div data-r="grid2" className="grid gap-3" style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr' }}>
          <Input
            className="max-[900px]:col-span-2"
            label="Search customer"
            placeholder="Number or name…"
            value={q}
            onChange={(e) => { setQ(e.target.value); setContactId('') }}
          />
          <Select label="Kind" value={system} onChange={(e) => setSystem(e.target.value)}>
            <option value="">All</option>
            {Object.entries(SYSTEM_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </Select>
          <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['sent', 'delivered', 'read', 'replied', 'failed', 'skipped', 'pending'].map((s) => (
              <option key={s} value={s}>{STATUS[s]}</option>
            ))}
          </Select>
          <Input label="From" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <Input label="To" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
      </Card>

      {/* Rows */}
      <Card>
        {loading && rows.length === 0 ? (
          <div className="py-8 text-center text-[13px]" style={{ color: 'var(--w-muted)' }}>Loading…</div>
        ) : rows.length === 0 ? (
          <div className="py-8 text-center text-[13px]" style={{ color: 'var(--w-muted)' }}>
            No sends in this range — widen the dates or clear the filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr style={{ color: 'var(--w-muted)' }}>
                  <th className="py-2 pr-3 font-semibold">Time</th>
                  <th className="py-2 pr-3 font-semibold">Customer</th>
                  <th className="py-2 pr-3 font-semibold">Kind</th>
                  <th className="py-2 pr-3 font-semibold">Message</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t align-top" style={{ borderColor: 'var(--w-border)' }}>
                    <td className="whitespace-nowrap py-2.5 pr-3" style={{ color: 'var(--w-muted)' }}>
                      {dateTime(r.at)}
                    </td>
                    <td className="py-2.5 pr-3">
                      {r.contact_id ? (
                        <button
                          className="text-left"
                          onClick={() => { setContactId(r.contact_id); setQ('') }}
                          title="Show only this customer's timeline"
                        >
                          <span className="font-semibold underline decoration-dotted underline-offset-2">
                            {r.name || 'No name'}
                          </span>
                          <span className="block text-[11.5px]" style={{ color: 'var(--w-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                            {r.phone}
                          </span>
                        </button>
                      ) : (
                        <span style={{ fontFamily: "'JetBrains Mono', monospace" }}>{r.phone ?? '—'}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3">
                      <Pill tone={SYSTEM_TONE[r.system] ?? 'gray'}>
                        {SYSTEM_LABELS[r.system as keyof typeof SYSTEM_LABELS] ?? r.system}{r.detail ? ` · ${r.detail}` : ''}
                      </Pill>
                    </td>
                    <td className="py-2.5 pr-3">
                      {r.template ? templateTitle(r.template) : '—'}
                    </td>
                    <td className="py-2.5 pr-3">
                      <Pill tone={STATUS_TONE[r.status] ?? 'gray'}>{STATUS[r.status] ?? r.status ?? '—'}</Pill>
                      {r.error && (
                        <div className="mt-1 max-w-[320px] text-[11.5px] leading-snug" style={{ color: 'var(--w-error-text)' }}>
                          {r.error}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length >= 300 && (
              <div className="mt-2 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                Showing the latest {rows.length} rows — narrow the dates or filters to see the rest.
              </div>
            )}
          </div>
        )}
      </Card>
    </Page>
  )
}
