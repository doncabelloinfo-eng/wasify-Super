import Link from 'next/link'
import { SEGMENT_LABEL, STAGE_TONE, stageDef, type Segment, type StageKey } from '@/lib/b2b/facts'
import { Pill, money, relTime } from '@/components/ui'

/** Who this is as a business. First thing in the side panel and in the contact window. */
export function BusinessCard({ lead, orders }: { lead: any; orders: any[] }) {
  const stage = lead.stage as StageKey
  const kit = lead.tracking_url ? <a href={lead.tracking_url} target="_blank" rel="noreferrer" style={{ color: 'var(--w-green-text)' }}>Track the parcel</a>
    : lead.kit_products?.length ? lead.kit_products.join(', ') : null
  const facts: Array<[string, React.ReactNode]> = [
    ['Type', lead.segment ? SEGMENT_LABEL[lead.segment as Segment] : null],
    ['Address', lead.address || lead.postal_code],
    ['Kit', kit],
    ['Shopify account', lead.shopify_company_id ? 'Created' : null],
  ]
  return (
    <div className="rounded-xl border p-3" style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)' }}>
      <div className="flex items-start justify-between gap-2">
        <b className="min-w-0 break-words text-[14px]">{lead.business_name || 'Business name not known'}</b>
        <Pill tone={STAGE_TONE[stage]}>{stageDef(stage).name}</Pill>
      </div>
      <dl className="mt-1.5 grid gap-x-3 gap-y-1 text-[12.5px]" style={{ gridTemplateColumns: 'auto 1fr' }}>
        {facts.filter(([, v]) => v).map(([label, value]) => (
          <div key={label} className="contents">
            <dt style={{ color: 'var(--w-muted)' }}>{label}</dt>
            <dd className="m-0 min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {orders.map((o) => (
        <div key={o.id} className="mt-1.5 flex items-center justify-between gap-2 pt-1.5 text-[12.5px]" style={{ borderTop: '1px solid var(--w-border)' }}>
          <span className="min-w-0">
            <b>{o.order_number || `#${o.shopify_order_id}`}</b> · {relTime(o.ordered_at)}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {Number(o.total) > 0 ? money(o.total, o.currency ?? 'EUR') : 'Free kit'}
            {(o.cancelled_at || Number(o.total) > 0) && <Pill tone={o.cancelled_at ? 'gray' : o.paid_at ? 'green' : 'amber'}>{o.cancelled_at ? 'Cancelled' : o.paid_at ? 'Paid' : 'Not paid'}</Pill>}
          </span>
        </div>
      ))}
      <Link href={`/leads?id=${lead.id}`} className="mt-2 inline-block text-[12.5px] font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>
        Open the lead ›
      </Link>
    </div>
  )
}
