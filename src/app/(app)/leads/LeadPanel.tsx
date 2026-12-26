'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button, ErrorState, Input, Modal, Pill, Select, Skeleton, dateTime, money, useToast, type PillTone } from '@/components/ui'
import { LEAD_SOURCE, OFFER, SEGMENT_LABEL, STAGES, isEmailKind, kindTitle, stageDef, stageIndex, type StageKey } from '@/lib/b2b/facts'
import { mediaSrc } from '@/lib/whatsapp/media-ref'
import { formatPhone } from '@/lib/phone'

const FIELDS = ['business_name', 'segment', 'postal_code', 'link', 'address', 'tax_id', 'provinces', 'sales_points'] as const
const JOB_TONE: Record<string, PillTone> = { done: 'green', failed: 'red', held: 'amber', pending: 'blue', running: 'blue', cancelled: 'gray' }
const JOB_LABEL: Record<string, string> = { done: 'Sent', failed: 'Failed', held: 'Waiting for you', pending: 'Scheduled', running: 'Sending', cancelled: 'Cancelled' }
const gidNumber = (gid: string) => gid.split('/').pop()
const ZONE: Record<string, string> = { free: 'Free', taken: 'Taken — goes on the waiting list', unknown: 'Not checked' }

export function LeadPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState<Record<string, string>>({})
  const [kit, setKit] = useState('')
  const [tracking, setTracking] = useState('')
  const [busy, setBusy] = useState('')
  const [confirming, setConfirming] = useState<null | 'no_cualificado' | 'company'>(null)

  const show = useCallback((json: any) => {
    setData(json)
    setForm(Object.fromEntries(FIELDS.map((k) => [k, json.lead[k] ?? ''])))
    setKit((json.lead.kit_products ?? []).join('\n'))
    setTracking(json.lead.tracking_url ?? '')
  }, [])

  const load = useCallback(async () => {
    setError('')
    const res = await fetch(`/api/b2b/leads/${id}`, { cache: 'no-store' })
    const json = await res.json()
    if (res.ok) show(json)
    else setError(json.error ?? 'Could not open the lead')
  }, [id, show])

  useEffect(() => {
    load()
  }, [load])

  async function call(method: 'POST' | 'PATCH', body: any, key: string, done?: string) {
    if (busy) return
    setBusy(key)
    try {
      const res = await fetch(`/api/b2b/leads/${id}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (!res.ok) {
        toast(json.error ?? 'That did not work', 'red')
        return
      }
      show(json)
      toast(json.message ?? done ?? 'Saved')
      onChanged()
    } catch {
      toast('Network error', 'red')
    } finally {
      setBusy('')
      setConfirming(null)
    }
  }

  const lead = data?.lead
  const contact = lead?.contacts
  /** The automatic account request, while it is not done. */
  const request = !lead?.shopify_company_id && data?.jobs.find((j: any) => j.kind === 'SHOPIFY_REQUEST' && ['pending', 'running', 'failed'].includes(j.status))
  const title = lead ? lead.business_name || contact?.name || 'Lead' : 'Lead'

  return (
    <Modal open onClose={onClose} title={title} width={720}>
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !lead && <div className="flex flex-col gap-3"><Skeleton h={20} /><Skeleton h={90} /><Skeleton h={160} /></div>}
      {lead && (
        <div className="flex flex-col gap-5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="green">{stageDef(lead.stage).name}</Pill>
            {lead.is_test && <Pill tone="blue">Test lead — nobody is messaged</Pill>}
            {contact?.opt_in_status === 'opted_out' && <Pill tone="red">Said STOP</Pill>}
            <span style={{ color: 'var(--w-muted)' }}>{[contact?.name, contact?.phone && formatPhone(contact.phone), contact?.email].filter(Boolean).join(' · ') || 'No contact details'}</span>
            {data.conversation_id && (
              <span className="ml-auto flex gap-3">
                {contact?.phone && <Link href={`/inbox?c=${data.conversation_id}`} className="font-semibold no-underline" style={{ color: '#16A34A' }}>WhatsApp ›</Link>}
                {contact?.email && <Link href={`/inbox?c=${data.conversation_id}&ch=email`} className="font-semibold no-underline" style={{ color: '#16A34A' }}>Email ›</Link>}
              </span>
            )}
          </div>

          {contact?.chat_summary && <div className="rounded-lg px-3 py-2.5" style={{ background: 'var(--w-canvas)' }}>{contact.chat_summary}</div>}

          {/* ------------- the decision only a person takes ------------- */}
          {!lead.verified_at && !lead.closed_at && (
            <Section title="Is it a real business?">
              {lead.verification_note && <p className="mb-2">{lead.verification_note}</p>}
              {data.media.length > 0 && (
                <div className="mb-2.5 flex flex-wrap gap-2">
                  {data.media.map((m: any) => {
                    const src = mediaSrc(m)
                    if (!src) return null
                    return m.content_type === 'image'
                      ? <a key={m.id} href={src} target="_blank" rel="noreferrer"><img src={src} alt="Photo sent by the business" className="h-36 rounded-lg object-cover" /></a>
                      : <a key={m.id} href={src} target="_blank" rel="noreferrer">Open file</a>
                  })}
                </div>
              )}
              {!lead.verification_note && !data.media.length && <p className="mb-2" style={{ color: 'var(--w-muted)' }}>They have not sent any proof yet.</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" loading={busy === 'verify'} onClick={() => call('POST', { action: 'move', stage: 'verificado' }, 'verify', 'Business verified')}>Verify</Button>
                {confirming === 'no_cualificado' ? (
                  <>
                    <Button variant="danger" loading={busy === 'reject'} onClick={() => call('POST', { action: 'move', stage: 'no_cualificado' }, 'reject', 'Lead closed')}>Yes, reject</Button>
                    <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
                  </>
                ) : (
                  <Button onClick={() => setConfirming('no_cualificado')}>Reject</Button>
                )}
              </div>
            </Section>
          )}

          <Section title="Stage">
            <div className="flex flex-wrap items-end gap-2.5">
              <Select
                className="w-[210px]" aria-label="Stage" value={lead.stage} disabled={!!busy}
                onChange={(e) => call('POST', { action: 'move', stage: e.target.value, tracking_url: tracking }, 'move', `Moved to ${stageDef(e.target.value as StageKey).name}`)}
              >
                {STAGES.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
              </Select>
              {lead.verified_at && stageIndex(lead.stage) <= stageIndex('kit_enviado') && (
                <>
                  <Input className="min-w-[230px] flex-1" label="Tracking link of the kit" placeholder="https://" value={tracking} onChange={(e) => setTracking(e.target.value)} />
                  {lead.stage !== 'kit_enviado' && (
                    <Button variant="primary" disabled={!tracking.trim()} loading={busy === 'kit'} onClick={() => call('POST', { action: 'move', stage: 'kit_enviado', tracking_url: tracking }, 'kit', 'Kit marked as sent')}>Kit sent</Button>
                  )}
                </>
              )}
            </div>
          </Section>

          <Section title="Messages">
            {data.jobs.filter((j: any) => j.text).length === 0 && <p style={{ color: 'var(--w-muted)' }}>Nothing is scheduled.</p>}
            <div className="flex flex-col gap-2">
              {data.jobs.filter((j: any) => j.text).map((j: any) => (
                <div key={j.id} className="rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--w-border)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <b>{kindTitle(j.kind)}</b>
                    <Pill tone={isEmailKind(j.kind) ? 'blue' : 'gray'}>{isEmailKind(j.kind) ? 'Email' : 'WhatsApp'}</Pill>
                    <Pill tone={JOB_TONE[j.status]}>{JOB_LABEL[j.status]}</Pill>
                    <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>{dateTime(j.status === 'done' || j.status === 'cancelled' ? j.updated_at : j.run_after)}</span>
                    {['held', 'pending', 'failed'].includes(j.status) && (
                      <span className="ml-auto"><Button size="sm" loading={busy === j.id} onClick={() => call('POST', { action: 'send', job_id: j.id }, j.id, 'Sent')}>Send now</Button></span>
                    )}
                  </div>
                  <div className="mt-1.5 leading-relaxed" style={{ color: 'var(--w-muted)' }}>{j.text}</div>
                  {j.last_error && <div className="mt-1 text-[12px]" style={{ color: j.status === 'failed' ? '#DC2626' : 'var(--w-muted)' }}>{j.last_error}</div>}
                </div>
              ))}
            </div>
          </Section>

          <Section title="Details">
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
              <Input label="Business name" value={form.business_name} onChange={(e) => setForm({ ...form, business_name: e.target.value })} />
              <Select label="Type" value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value })}>
                <option value="">Not known</option>
                {Object.entries(SEGMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
              <Input label="Postal code" inputMode="numeric" value={form.postal_code} onChange={(e) => setForm({ ...form, postal_code: e.target.value })} hint={lead.segment === 'DIS' ? undefined : `Map place: ${ZONE[lead.zone_status]}`} />
              <Input label="Instagram, web or Google Maps" value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} />
              <Input label="Shipping address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
              <Input label="NIF" value={form.tax_id} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} />
              {form.segment === 'DIS' && (
                <>
                  <Input label="Provinces" value={form.provinces} onChange={(e) => setForm({ ...form, provinces: e.target.value })} />
                  <Input label="Points of sale" value={form.sales_points} onChange={(e) => setForm({ ...form, sales_points: e.target.value })} />
                </>
              )}
            </div>
            <label className="mt-3 block">
              <span className="mb-1.5 block text-[12.5px] font-medium">Kit products, one per line (up to {OFFER.kitItems})</span>
              <textarea rows={3} value={kit} onChange={(e) => setKit(e.target.value)} className="w-full resize-y rounded-lg border px-3 py-2 text-[13px] outline-none" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }} />
            </label>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button variant="primary" loading={busy === 'save'} onClick={() => call('PATCH', { ...form, segment: form.segment || undefined, kit_products: kit.split('\n') }, 'save', 'Details saved')}>Save details</Button>
              {lead.segment !== 'DIS' && lead.postal_code && (
                <Button loading={busy === 'zone'} onClick={() => call('POST', { action: 'zone' }, 'zone', 'Map place checked')}>Check map place</Button>
              )}
            </div>
          </Section>

          <Section title="Shopify">
            <div className="flex flex-wrap items-center gap-2">
              {lead.shopify_customer_id ? <Pill tone="green">Customer saved</Pill> : lead.verified_at && (
                <Button loading={busy === 'shopify'} onClick={() => call('POST', { action: 'shopify' }, 'shopify', 'Customer saved in Shopify')}>Save as customer</Button>
              )}
              {lead.account_active_at ? <Pill tone="green">Account approved</Pill> : lead.shopify_company_id ? <Pill tone="amber">Account waiting for your approval</Pill> : confirming === 'company' ? (
                <>
                  <span>Create {lead.business_name || contact?.name} as a company, without permission to order?</span>
                  <Button variant="primary" loading={busy === 'company'} onClick={() => call('POST', { action: 'company' }, 'company')}>Create</Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
                </>
              ) : <Button onClick={() => setConfirming('company')}>Request company account</Button>}
              {lead.shopify_company_id && data.admin_url && (
                <a href={`${data.admin_url}/companies/${gidNumber(lead.shopify_company_id)}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={{ color: '#16A34A' }}>Open in Shopify ›</a>
              )}
            </div>
            {request && <p className="mt-2 text-[12px]" style={{ color: request.status === 'failed' ? '#DC2626' : 'var(--w-muted)' }}>{request.status === 'failed' ? `The automatic request failed: ${request.last_error}` : 'The account request is on its way.'}</p>}
          </Section>

          {data.orders.length > 0 && (
            <Section title="Orders">
              <div className="flex flex-col gap-1.5">
                {data.orders.map((o: any) => (
                  <div key={o.id} className="flex flex-wrap items-center gap-2">
                    <a href={data.admin_url ? `${data.admin_url}/orders/${o.shopify_order_id}` : undefined} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={{ color: '#16A34A' }}>{o.order_number ?? 'Order'}</a>
                    <span>{Number(o.total) > 0 ? money(o.total, o.currency ?? 'EUR') : 'Free kit'}</span>
                    <Pill tone={o.cancelled_at ? 'gray' : o.shipped_at ? 'green' : o.paid_at ? 'blue' : 'amber'}>{o.cancelled_at ? 'Cancelled' : o.shipped_at ? 'Shipped' : o.paid_at ? 'Paid' : Number(o.total) > 0 ? 'Not paid' : 'Not shipped'}</Pill>
                    {o.tracking_url && <a href={o.tracking_url} target="_blank" rel="noreferrer">Tracking</a>}
                    <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>{dateTime(o.ordered_at)}</span>
                  </div>
                ))}
              </div>
            </Section>
          )}

          <Section title="Where it came from">
            <div style={{ color: 'var(--w-muted)' }}>
              {[lead.campaign_name, lead.adset_name, lead.ad_name, lead.form_name].filter(Boolean).join(' › ') || (LEAD_SOURCE[lead.source]?.long ?? 'Meta form')} · {dateTime(lead.submitted_at ?? lead.created_at)}
              {lead.consent && ' · accepted to be contacted'}
            </div>
            {lead.raw_answers?.length > 0 && (
              <details className="mt-1.5">
                <summary className="cursor-pointer">Form answers</summary>
                {lead.raw_answers.map((a: any) => <div key={a.name} className="mt-1"><span style={{ color: 'var(--w-muted)' }}>{a.name.replace(/_/g, ' ')}:</span> {(a.values ?? []).join(', ')}</div>)}
              </details>
            )}
          </Section>
        </div>
      )}
    </Modal>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-[13.5px] font-semibold">{title}</h3>
      {children}
    </section>
  )
}
