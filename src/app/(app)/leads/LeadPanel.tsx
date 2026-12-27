'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button, ErrorState, Input, Modal, Pill, Select, Skeleton, dateTime, money, useAsk, useToast, type PillTone } from '@/components/ui'
import { LEAD_SOURCE, SEGMENT_LABEL, STAGES, STAGE_TONE, isEmailKind, kindLabel, stageDef, stageIndex, trackingLink, type StageKey } from '@/lib/b2b/facts'
import { kitRule } from '@/lib/b2b/offer'
import { mediaSrc } from '@/lib/whatsapp/media-ref'
import { formatPhone } from '@/lib/phone'
import { MoveBox } from './MoveBox'

const FIELDS = ['business_name', 'segment', 'postal_code', 'link', 'address', 'city', 'tax_id', 'provinces', 'sales_points'] as const
const JOB_TONE: Record<string, PillTone> = { done: 'green', failed: 'red', held: 'amber', pending: 'blue', running: 'blue', cancelled: 'gray' }
const JOB_LABEL: Record<string, string> = { done: 'Sent', failed: 'Failed', held: 'Waiting for you', pending: 'Scheduled', running: 'Sending', cancelled: 'Cancelled' }
const gidNumber = (gid: string) => gid.split('/').pop()
const ZONE: Record<string, string> = { free: 'Area on the map: free', taken: 'Area on the map: taken, they go on the waiting list', unknown: 'Area on the map: not checked' }

export function LeadPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const ask = useAsk()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState<Record<string, string>>({})
  const [kit, setKit] = useState('')
  const [tracking, setTracking] = useState('')
  const [busy, setBusy] = useState('')
  const [moving, setMoving] = useState<StageKey | null>(null)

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

  const lead = data?.lead
  /** What was typed and is not saved yet. */
  const changes: Record<string, any> = {}
  if (lead) {
    for (const k of FIELDS) if ((form[k] ?? '').trim() !== (lead[k] ?? '') && !(k === 'segment' && !form[k])) changes[k] = form[k]
    if (kit.trim() !== (lead.kit_products ?? []).join('\n').trim()) changes.kit_products = kit.split('\n')
    if (tracking.trim() !== (lead.tracking_url ?? '')) changes.tracking_url = tracking
  }
  const unsaved = Object.keys(changes).length > 0

  async function change(method: 'POST' | 'PATCH', body: any): Promise<any | null> {
    try {
      const res = await fetch(`/api/b2b/leads/${id}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (!res.ok) {
        toast(json.error ?? 'That did not work', 'red')
        return null
      }
      show(json)
      onChanged()
      return json
    } catch {
      toast('No connection. Nothing was changed.', 'red')
      return null
    }
  }

  /** Every button saves what was typed first, so it can never be lost or ignored. */
  async function run(key: string, body: any | null, done: string) {
    if (busy) return
    setBusy(key)
    const saved = !unsaved || (await change('PATCH', changes))
    const json = saved && (body ? await change('POST', body) : saved)
    if (json) toast(json.message ?? done)
    setBusy('')
  }

  async function startMove(to: StageKey) {
    if (busy || to === lead.stage) return
    // The box asks for the tracking link itself.
    if (unsaved) {
      setBusy('move')
      const saved = await change('PATCH', changes)
      setBusy('')
      if (!saved) return
    }
    setMoving(to)
  }

  async function approve() {
    const yes = await ask({ title: 'Approve this account?', body: `${title} can then sign in to the shop and order at wholesale prices.`, yes: 'Approve account' })
    if (yes !== null) run('approve', { action: 'approve' }, 'Account open')
  }

  async function close() {
    if (unsaved && (await ask({ title: 'Close without saving?', body: 'What you typed is not saved yet.', yes: 'Close without saving', danger: true })) === null) return
    onClose()
  }

  const contact = lead?.contacts
  const proof = lead && (!!lead.verification_note || data.media.length > 0)
  const link = trackingLink(tracking)
  const typed = data ? kitRule(data.offer, (form.segment || null) as any) : null
  /** The automatic work in Shopify, while it is not done. */
  const request = data?.jobs.find((j: any) => j.kind === 'SHOPIFY_REQUEST' && ['pending', 'running', 'failed'].includes(j.status))
  const missing = lead ? [!contact?.email && 'email', !lead.address && 'address', !lead.city && 'city', !lead.postal_code && 'postal code', !lead.tax_id && 'NIF'].filter(Boolean) : []
  const title = lead ? lead.business_name || contact?.name || 'Lead' : 'Lead'

  return (
    <>
    <Modal open onClose={close} title={title} width={720}>
      {error && <ErrorState error={error} onRetry={load} />}
      {!error && !lead && <div className="flex flex-col gap-3"><Skeleton h={20} /><Skeleton h={90} /><Skeleton h={160} /></div>}
      {lead && (
        <div className="flex flex-col gap-5 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={STAGE_TONE[lead.stage as StageKey]}>{stageDef(lead.stage).name}</Pill>
            {lead.is_test && <Pill tone="blue">Test lead — nobody is messaged</Pill>}
            {contact?.opt_in_status === 'opted_out' && <Pill tone="red">Said STOP</Pill>}
            {contact?.is_blocked && <Pill tone="red">Number blocked</Pill>}
            <span style={{ color: 'var(--w-muted)' }}>{[contact?.name, contact?.phone && formatPhone(contact.phone), contact?.email].filter(Boolean).join(' · ') || 'No contact details'}</span>
            {data.conversation_id && (
              <span className="ml-auto flex gap-3">
                {contact?.phone && <Link href={`/inbox?c=${data.conversation_id}`} className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>WhatsApp ›</Link>}
                {contact?.email && <Link href={`/inbox?c=${data.conversation_id}&ch=email`} className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>Email ›</Link>}
              </span>
            )}
          </div>

          {contact?.chat_summary && <div className="rounded-lg px-3 py-2.5" style={{ background: 'var(--w-canvas)' }}>{contact.chat_summary}</div>}

          {/* ------------- the decision only a person takes ------------- */}
          {!lead.verified_at && !lead.closed_at ? (
            <Section title="Is it a real business?">
              {proof ? <Proof lead={lead} media={data.media} /> : <p className="mb-2" style={{ color: 'var(--w-muted)' }}>They have not sent any proof yet.</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" disabled={!!busy} onClick={() => startMove('verificado')}>Verify…</Button>
                <Button disabled={!!busy} onClick={() => startMove('no_cualificado')}>Reject…</Button>
                <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>You see what the customer gets before anything happens.</span>
              </div>
            </Section>
          ) : proof && (
            <details>
              <summary className="cursor-pointer text-[13.5px] font-semibold">Proof of the business</summary>
              <div className="mt-2"><Proof lead={lead} media={data.media} /></div>
            </details>
          )}

          <Section title="Stage">
            <div className="flex flex-wrap items-end gap-2.5">
              <Select className="w-[210px]" aria-label="Stage" value={lead.stage} disabled={!!busy} onChange={(e) => startMove(e.target.value as StageKey)}>
                {STAGES.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
              </Select>
              {[null, 'without_order'].includes(kitRule(data.offer, lead.segment)) && lead.verified_at && stageIndex(lead.stage) < stageIndex('kit_enviado') && (
                <Button variant="primary" disabled={!!busy} onClick={() => startMove('kit_enviado')}>Kit sent…</Button>
              )}
            </div>
            {lead.verified_at && (lead.tracking_url || lead.stage === 'kit_enviado') && (
              <div className="mt-3 flex flex-wrap items-end gap-2.5">
                <Input
                  className="min-w-[230px] flex-1" label="Tracking link or Correos number of the kit" value={tracking} onChange={(e) => setTracking(e.target.value)}
                  hint={tracking.trim() && !link ? 'That is not a link or a tracking number' : undefined}
                />
                {'tracking_url' in changes ? (
                  <Button variant="primary" disabled={!!tracking.trim() && !link} loading={busy === 'link'} onClick={() => run('link', null, 'Tracking link saved')}>Save link</Button>
                ) : lead.tracking_url && <a href={lead.tracking_url} target="_blank" rel="noreferrer" className="pb-2 font-semibold no-underline">Open ›</a>}
              </div>
            )}
          </Section>

          <Section title="Messages">
            {data.jobs.filter((j: any) => j.text).length === 0 && <p style={{ color: 'var(--w-muted)' }}>Nothing is scheduled.</p>}
            <div className="flex flex-col gap-2">
              {data.jobs.filter((j: any) => j.text).map((j: any) => (
                <div key={j.id} className="rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--w-border)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <b>{j.title ?? kindLabel(j.kind)}</b>
                    <Pill tone={isEmailKind(j.kind) ? 'blue' : 'gray'}>{isEmailKind(j.kind) ? 'Email' : 'WhatsApp'}</Pill>
                    <Pill tone={JOB_TONE[j.status]}>{JOB_LABEL[j.status]}</Pill>
                    <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>{dateTime(j.status === 'done' || j.status === 'cancelled' ? j.updated_at : j.run_after)}</span>
                    {['held', 'pending', 'failed'].includes(j.status) && (
                      <span className="ml-auto flex gap-1.5">
                        <Button size="sm" variant="ghost" disabled={!!busy} loading={busy === `x${j.id}`} onClick={() => run(`x${j.id}`, { action: 'cancel', job_id: j.id }, 'It will not be sent')}>Cancel</Button>
                        <Button size="sm" disabled={!!busy} loading={busy === j.id} onClick={() => run(j.id, { action: 'send', job_id: j.id }, 'Sent')}>Send now</Button>
                      </span>
                    )}
                  </div>
                  <div lang="es" className="mt-1.5 leading-relaxed" style={{ color: 'var(--w-muted)' }}>{j.text}</div>
                  {j.flow && <Link href={`/flows/${j.flow.id}`} className="mt-1 inline-block text-[12px] no-underline" style={{ color: 'var(--w-green-text)' }}>From “{j.flow.name}” ›</Link>}
                  {j.last_error && <div className="mt-1 text-[12px]" style={{ color: j.status === 'failed' ? 'var(--w-error-text)' : 'var(--w-muted)' }}>{j.last_error}</div>}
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
              <Input label="Postal code" inputMode="numeric" value={form.postal_code} onChange={(e) => setForm({ ...form, postal_code: e.target.value })} hint={lead.segment === 'DIS' ? undefined : ZONE[lead.zone_status]} />
              <Input label="Instagram, web or Google Maps" value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} />
              <Input label="Shipping address" placeholder="Street and number" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
              <Input label="City" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
              <Input label="NIF" value={form.tax_id} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} />
              {form.segment === 'DIS' && (
                <>
                  <Input label="Provinces" value={form.provinces} onChange={(e) => setForm({ ...form, provinces: e.target.value })} />
                  <Input label="Points of sale" value={form.sales_points} onChange={(e) => setForm({ ...form, sales_points: e.target.value })} />
                </>
              )}
            </div>
            {typed !== 'none' && <label className="mt-3 block">
              <span className="mb-1.5 block text-[12.5px] font-medium">Kit products, one per line (up to {data.offer.kitItems}){typed === 'with_first_order' && '. They go inside the first order'}</span>
              <textarea rows={3} lang="es" spellCheck={false} value={kit} onChange={(e) => setKit(e.target.value)} className="w-full resize-y rounded-lg border px-3 py-2 text-[13px] outline-none" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }} />
            </label>}
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button variant="primary" disabled={!unsaved} loading={busy === 'save'} onClick={() => run('save', null, 'Details saved')}>Save details</Button>
              {lead.segment !== 'DIS' && lead.postal_code && (
                <Button loading={busy === 'zone'} onClick={() => run('zone', { action: 'zone' }, 'Area checked')}>Check if the area is free</Button>
              )}
              {unsaved && <span className="self-center text-[12.5px] font-semibold" style={{ color: 'var(--w-amber-text)' }}>Not saved yet</span>}
            </div>
          </Section>

          <Section title="Shopify">
            <div className="flex flex-wrap items-center gap-2">
              {lead.shopify_customer_id && <Pill tone="green">Customer saved</Pill>}
              {lead.account_active_at ? <Pill tone="green">Account open, can order</Pill> : lead.shopify_company_id && <Pill tone="amber">Cannot order yet</Pill>}
              {lead.shopify_company_id && !lead.account_active_at && (
                <Button variant="primary" disabled={!!busy} loading={busy === 'approve'} onClick={approve}>Approve account…</Button>
              )}
              <Button variant={lead.shopify_customer_id ? 'ghost' : 'secondary'} disabled={!!busy} loading={busy === 'company'} onClick={() => run('company', { action: 'company' }, 'Saved in Shopify')}>
                {lead.shopify_customer_id ? 'Update in Shopify' : 'Save in Shopify'}
              </Button>
              {data.admin_url && lead.shopify_customer_id && (
                <a href={`${data.admin_url}/customers/${gidNumber(lead.shopify_customer_id)}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>Customer ›</a>
              )}
              {data.admin_url && lead.shopify_company_id && (
                <a href={`${data.admin_url}/companies/${gidNumber(lead.shopify_company_id)}`} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>Company ›</a>
              )}
            </div>
            {missing.length > 0 && <p className="mt-2 text-[12px]" style={{ color: 'var(--w-muted)' }}>Still missing for Shopify: {missing.join(', ')}. Whatever comes in, here or in the chat, goes to Shopify by itself.</p>}
            {request && <p className="mt-2 text-[12px]" style={{ color: request.status === 'failed' ? 'var(--w-error-text)' : 'var(--w-muted)' }}>{request.status === 'failed' ? `Shopify did not take it: ${request.last_error}` : 'On its way to Shopify.'}</p>}
          </Section>

          {data.orders.length > 0 && (
            <Section title="Orders">
              <div className="flex flex-col gap-1.5">
                {data.orders.map((o: any) => (
                  <div key={o.id} className="flex flex-wrap items-center gap-2">
                    <a href={data.admin_url ? `${data.admin_url}/orders/${o.shopify_order_id}` : undefined} target="_blank" rel="noreferrer" className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>{o.order_number ?? 'Order'}</a>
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
            </div>
            {lead.source === 'meta_form' && !lead.is_test && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Pill tone={lead.consent ? 'green' : 'red'}>{lead.consent ? 'WhatsApp and email: agreed' : 'WhatsApp and email: no permission found'}</Pill>
                <Pill tone={lead.call_consent ? 'green' : 'gray'}>{lead.call_consent ? 'Phone calls: agreed, also by an AI voice' : 'Phone calls: did not agree'}</Pill>
              </div>
            )}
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
    {moving && <MoveBox leadId={id} to={moving} data={data} onClose={() => setMoving(null)} onMoved={(json) => { setMoving(null); show(json); onChanged() }} />}
    </>
  )
}

function Proof({ lead, media }: { lead: any; media: any[] }) {
  return (
    <>
      {lead.verification_note && <p className="mb-2">{lead.verification_note}</p>}
      {media.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-2">
          {media.map((m) => {
            const src = mediaSrc(m)
            if (!src) return null
            return m.content_type === 'image'
              ? <a key={m.id} href={src} target="_blank" rel="noreferrer"><img src={src} alt="Photo sent by the business" className="h-36 rounded-lg object-cover" /></a>
              : <a key={m.id} href={src} target="_blank" rel="noreferrer">Open file</a>
          })}
        </div>
      )}
    </>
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
