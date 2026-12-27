'use client'

import { useEffect, useState } from 'react'
import { avatarColors, contactLabel, formatPhone, initialsOf } from '@/lib/phone'
import { Button, Pill, money, relTime } from '@/components/ui'
import { IconBlock, IconChevronLeft } from '@/components/icons'
import { BusinessCard } from './BusinessCard'
import type { Conv } from './types'

export function ContactPanel({
  conversation,
  wide,
  onBack,
  onToast,
  onBlock,
}: {
  conversation: Conv
  /** It has the place of the chat, not a column beside it. */
  wide: boolean
  onBack: () => void
  onToast: (t: string, tone?: any) => void
  onBlock: (on: boolean) => void
}) {
  const [detail, setDetail] = useState<any>(null)

  useEffect(() => {
    setDetail(null)
    fetch(`/api/contacts/${conversation.contact_id}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then(setDetail)
      .catch(() => {})
  }, [conversation.contact_id])

  const c = detail?.contact
  const colors = avatarColors(conversation.contacts?.phone || conversation.id)
  const shop = Number(c?.orders_count ?? 0) > 0 || (detail?.orders ?? []).length > 0
  const blocked = !!conversation.contacts?.is_blocked
  const section = 'mb-1.5 mt-4 text-[12px] font-bold'

  return (
    <div
      className={`overflow-y-auto ${wide ? 'min-w-0 flex-1' : ''}`}
      style={{
        width: wide ? '100%' : 300,
        minWidth: wide ? 0 : 300,
        background: 'var(--w-card)',
        borderLeft: '1px solid var(--w-border)',
      }}
    >
      {wide && (
        <button
          onClick={onBack}
          className="flex min-h-11 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-4 text-[13px]"
          style={{ borderBottom: '1px solid var(--w-border)', color: 'var(--w-text)' }}
        >
          <IconChevronLeft size={17} /> Back to chat
        </button>
      )}

      <div className="px-4 py-5 text-center">
        <span
          className="mx-auto mb-2.5 flex h-14 w-14 items-center justify-center rounded-full text-[18px] font-bold"
          style={{ background: colors.bg, color: colors.fg }}
        >
          {initialsOf(conversation.contacts?.name || conversation.contacts?.email, conversation.contacts?.phone)}
        </span>
        <div className="break-words text-[15px] font-bold">{contactLabel(conversation.contacts)}</div>
        {conversation.contacts?.phone && (
          <div className="text-[12px]" style={{ fontFamily: "'JetBrains Mono', monospace", color: 'var(--w-muted)' }}>
            {formatPhone(conversation.contacts.phone)}
          </div>
        )}
        {conversation.contacts?.email && (
          <div className="truncate text-[12px]" style={{ color: 'var(--w-muted)' }}>
            {conversation.contacts.email}
          </div>
        )}

        <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
          {(detail?.tags ?? []).map((t: any) => (
            <span
              key={t.id}
              className="rounded-full px-2 py-[2px] text-[11px] font-semibold"
              style={{ background: 'var(--w-greentint)', color: 'var(--w-green-text)' }}
            >
              {t.name}
            </span>
          ))}
          {c?.opt_in_status === 'opted_in' && (
            <span
              className="rounded-full px-2 py-[2px] text-[11px] font-semibold"
              style={{ background: 'var(--w-greentint)', color: 'var(--w-green-text)' }}
            >
              Agreed to messages
            </span>
          )}
          {c?.opt_in_status === 'opted_out' && (
            <span
              className="rounded-full px-2 py-[2px] text-[11px] font-semibold"
              style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}
            >
              Asked to stop
            </span>
          )}
          {blocked && <Pill tone="red">Blocked</Pill>}
        </div>
      </div>

      <div className="px-4 pb-6">
        {!detail && <div className="w-skel" style={{ height: 96 }} />}
        {detail?.lead && <BusinessCard lead={detail.lead} orders={detail.b2b_orders ?? []} />}

        {shop && <>
        <div className="mt-4 flex items-center justify-between">
          <div className={section} style={{ color: 'var(--w-muted)', margin: 0 }}>
            Shopify
          </div>
          {c?.rfm_segment && <Pill tone="blue">{c.rfm_segment.toUpperCase()}</Pill>}
        </div>

        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {[
            ['Total spent', money(c?.lifetime_spent ?? 0)],
            ['Orders', String(c?.orders_count ?? 0)],
            ['Average order', money(c?.avg_order_value ?? 0)],
            ['Last order', c?.last_order_at ? relTime(c.last_order_at) : '—'],
            ['Country', c?.country || '—'],
            ['Marketing', c?.accepts_marketing ? 'Yes' : 'No'],
          ].map(([label, value]) => (
            <div
              key={label}
              className="rounded-lg border px-2.5 py-2"
              style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)' }}
            >
              <div className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                {label}
              </div>
              <div className="mt-0.5 truncate text-[13px] font-bold">{value}</div>
            </div>
          ))}
        </div>

        <div className={section} style={{ color: 'var(--w-muted)' }}>
          Recent orders
        </div>
        {(
          (detail?.orders ?? []).slice(0, 3).map((o: any) => (
            <div
              key={o.id}
              className="flex items-center justify-between gap-2 py-2"
              style={{ borderBottom: '1px solid var(--w-border)' }}
            >
              <span className="min-w-0">
                <span
                  className="block truncate text-[12.5px] font-semibold"
                  style={{ fontFamily: "'JetBrains Mono', monospace" }}
                >
                  #{o.order_number || o.shopify_order_id}
                </span>
                <span className="block text-[11px]" style={{ color: 'var(--w-muted)' }}>
                  {relTime(o.shopify_created_at)} · {money(o.total_price, o.currency ?? 'EUR')}
                </span>
              </span>
              <Pill tone={o.financial_status === 'paid' ? 'green' : o.is_cod ? 'amber' : 'gray'}>
                {o.is_cod && o.financial_status !== 'paid' ? 'COD pending' : o.financial_status || 'pending'}
              </Pill>
            </div>
          ))
        )}
        </>}

        {(detail?.deals ?? []).length > 0 && <>
        <div className={section} style={{ color: 'var(--w-muted)' }}>
          Open deals
        </div>
        {(
          (detail?.deals ?? []).map((d: any) => (
            <div
              key={d.id}
              className="mb-1.5 rounded-lg border px-2.5 py-2"
              style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)' }}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[12.5px] font-bold">{d.title}</span>
                <span className="text-[12.5px] font-bold" style={{ color: 'var(--w-info-text)' }}>
                  {money(d.value, d.currency)}
                </span>
              </div>
              <div className="text-[11px]" style={{ color: 'var(--w-muted)' }}>
                Stage: {d.stage_name ?? '—'}
              </div>
            </div>
          ))
        )}
        </>}

        {detail?.openCheckout && <>
        <div className={section} style={{ color: 'var(--w-muted)' }}>
          Cart
        </div>
        {(
          <div className="text-[12px]" style={{ color: 'var(--w-muted)' }}>
            Checkout started {relTime(detail.openCheckout.shopify_created_at)}, not completed —{' '}
            <b style={{ color: 'var(--w-text)' }}>
              {money(detail.openCheckout.total_price, detail.openCheckout.currency ?? 'EUR')}
            </b>
          </div>
        )}
        </>}

        <div className={section} style={{ color: 'var(--w-muted)' }}>
          Notes
        </div>
        <NoteComposer contactId={conversation.contact_id} notes={detail?.notes ?? []} onSaved={onToast} />

        {conversation.contacts?.phone && (
          <Button className="mt-5 w-full" onClick={() => onBlock(!blocked)}>
            <IconBlock size={15} /> {blocked ? 'Unblock this number' : 'Block this number'}
          </Button>
        )}
      </div>
    </div>
  )
}

function NoteComposer({
  contactId,
  notes,
  onSaved,
}: {
  contactId: string
  notes: any[]
  onSaved: (t: string, tone?: any) => void
}) {
  const [value, setValue] = useState('')
  const [list, setList] = useState(notes)

  useEffect(() => setList(notes), [notes])

  async function save() {
    const body = value.trim()
    if (!body) return
    const res = await fetch(`/api/contacts/${contactId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    }).catch(() => null)
    if (res?.ok) {
      const json = await res.json()
      setList((prev) => [json.note, ...prev])
      setValue('')
      onSaved('Note saved')
    } else onSaved('Could not save the note. Try again.', 'red')
  }

  return (
    <>
      <div className="flex gap-1.5">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          aria-label="Add a note"
          placeholder="Add a note…"
          className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
          style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)' }}
        />
        <Button size="sm" onClick={save} disabled={!value.trim()}>
          Add
        </Button>
      </div>
      <div className="mt-2 flex flex-col gap-1.5">
        {list.slice(0, 5).map((n: any) => (
          <div
            key={n.id}
            className="rounded-lg px-2.5 py-1.5 text-[12px]"
            style={{ background: 'var(--w-card2)' }}
          >
            {n.body}
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--w-muted)' }}>
              {n.author_name || 'You'} · {relTime(n.created_at)}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
