'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button, ErrorState, Modal, Pill, Skeleton, dateTime, money, shortDate, useToast, type PillTone } from '@/components/ui'
import type { Company, CompanyOrder } from '@/lib/b2b/companies'
import { SEGMENT_LABEL, stageDef, type StageKey } from '@/lib/b2b/facts'
import { formatPhone } from '@/lib/phone'

type Detail = {
  company: Company & { lead: { id: string; stage: StageKey } | null }
  address: string | null
  tax_id: string | null
  orders: CompanyOrder[]
  /** There are orders Shopify did not hand over. */
  older: boolean
  admin_url: string
}

/** PARTIALLY_REFUNDED → Partially refunded */
const words = (key: string) => key.charAt(0) + key.slice(1).toLowerCase().replace(/_/g, ' ')
const PAYMENT: Record<string, [string, PillTone]> = { PAID: ['Paid', 'green'], PENDING: ['Not paid', 'amber'], REFUNDED: ['Refunded', 'gray'], VOIDED: ['Voided', 'gray'] }
const SHIPPING: Record<string, [string, PillTone]> = { FULFILLED: ['Shipped', 'green'], UNFULFILLED: ['Not shipped', 'amber'] }
const green = { color: 'var(--w-green-text)' }
const muted = { color: 'var(--w-muted)' }

export function CompanyPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast()
  const router = useRouter()
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch(`/api/companies/${id}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
    } catch (e: any) {
      setError(e.message)
    }
  }, [id])

  useEffect(() => {
    load()
  }, [load])

  async function write(channel: 'whatsapp' | 'email') {
    if (busy) return
    setBusy(channel)
    try {
      const res = await fetch(`/api/companies/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel }) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      router.push(`/inbox?c=${json.conversation_id}${channel === 'email' ? '&ch=email' : ''}`)
    } catch (e: any) {
      toast(e.message, 'red')
      setBusy('')
    }
  }

  const c = data?.company

  return (
    <Modal open onClose={onClose} title={c?.name ?? 'Company'} width={720}>
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !data && <div className="flex flex-col gap-3"><Skeleton h={20} /><Skeleton h={90} /><Skeleton h={160} /></div>}
      {data && c && (
        <div className="flex flex-col gap-5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={c.can_order ? 'green' : 'amber'}>{c.can_order ? 'Can order' : 'Waiting for approval'}</Pill>
            {c.segment && <Pill>{SEGMENT_LABEL[c.segment]}</Pill>}
            <Pill tone={c.email_offers ? 'green' : 'gray'}>{c.email_offers ? 'Agreed to offers by email' : 'Did not agree to offers by email'}</Pill>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {c.phone && <Button variant="primary" disabled={!!busy} loading={busy === 'whatsapp'} onClick={() => write('whatsapp')}>WhatsApp chat</Button>}
            {c.email && <Button disabled={!!busy} loading={busy === 'email'} onClick={() => write('email')}>Email</Button>}
            {c.lead && <Link href={`/leads?id=${c.lead.id}`} className="font-semibold no-underline" style={green}>Lead: {stageDef(c.lead.stage).name} ›</Link>}
            <a href={`${data.admin_url}/companies/${c.id}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={green}>{c.can_order || c.lead ? 'Shopify ›' : 'Approve it in Shopify ›'}</a>
          </div>

          <dl className="m-0 grid gap-x-5 gap-y-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
            <Fact name="Contact" value={c.person} />
            <Fact name="Phone" value={c.phone && formatPhone(c.phone)} />
            <Fact name="Email" value={c.email} />
            <Fact name="Address" value={data.address} />
            <Fact name="NIF" value={data.tax_id} />
            <Fact name="Company since" value={shortDate(c.since)} />
          </dl>

          <section>
            <h3 className="mb-2 text-[13.5px] font-semibold">Orders{c.orders > 0 && `: ${c.orders}, ${money(c.spent, c.currency)} in total`}</h3>
            {!data.orders.length && !c.orders && <p style={muted}>This company has not ordered yet.</p>}
            <div className="flex flex-col gap-2.5">
              {data.orders.map((o) => <Order key={o.id} order={o} admin={data.admin_url} />)}
            </div>
            {data.older && (
              <p className="mt-2 text-[12.5px]" style={muted}>
                Not all orders are here: Shopify gives the app the last 60 days, 20 orders at most. <a href={`${data.admin_url}/companies/${c.id}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={green}>See all in Shopify ›</a>
              </p>
            )}
          </section>
        </div>
      )}
    </Modal>
  )
}

function Fact({ name, value }: { name: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px]" style={muted}>{name}</dt>
      <dd className="m-0 [overflow-wrap:anywhere]">{value || '—'}</dd>
    </div>
  )
}

function Order({ order: o, admin }: { order: CompanyOrder; admin: string }) {
  const payment = o.payment && (PAYMENT[o.payment] ?? [words(o.payment), 'gray'])
  const shipping = o.shipping && (SHIPPING[o.shipping] ?? [words(o.shipping), 'blue'])
  return (
    <div className="rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--w-border)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <a href={`${admin}/orders/${o.id}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={green}>{o.number} ›</a>
        {o.cancelled ? <Pill>Cancelled</Pill> : (
          <>
            {o.total > 0 && payment && <Pill tone={payment[1] as PillTone}>{payment[0]}</Pill>}
            {shipping && <Pill tone={shipping[1] as PillTone}>{shipping[0]}</Pill>}
          </>
        )}
        <span className="text-[12px]" style={muted}>{dateTime(o.at)}</span>
        <b className="ml-auto">{o.total > 0 ? money(o.total, o.currency) : 'Free'}</b>
      </div>
      {o.items.length > 0 && (
        <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
          {o.items.map((i, at) => (
            <li key={at} className="flex gap-2.5">
              <span className="w-8 shrink-0 text-right" style={muted}>{i.quantity} ×</span>
              <span lang="es" className="min-w-0 flex-1">{i.title}</span>
              <span className="shrink-0" style={muted}>{i.total == null ? '' : i.total > 0 ? money(i.total, o.currency) : 'Free'}</span>
            </li>
          ))}
        </ul>
      )}
      {o.more_items && <p className="mt-1 text-[12.5px]" style={muted}>More products in Shopify.</p>}
      {o.tracking.map((t, at) => (
        <div key={at} className="mt-2 text-[12.5px]">
          Parcel: {t.url ? <a href={t.url} target="_blank" rel="noreferrer" className="font-semibold no-underline [overflow-wrap:anywhere]" style={green}>{t.number ?? 'Follow it'} ›</a> : t.number}
        </div>
      ))}
    </div>
  )
}
