'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button, Card, CardTitle, ErrorState, Input, Pill, Select, TableSkeleton, Textarea, useToast } from '@/components/ui'
import { IconPlus, IconX } from '@/components/icons'
import { SEGMENT_LABEL, type Segment } from '@/lib/b2b/facts'
import { KIT_RULE_LABEL, type Offer } from '@/lib/b2b/offer'

type Behind = Array<{ title: string; wrong: string[]; flow: { id: string; name: string } }>
/** Numbers stay text while they are typed, so a field can be empty for a moment. */
type Form = Omit<Offer, 'kitItems' | 'kitMaxValue' | 'firstOrderDiscount' | 'freeShippingFrom' | 'ladder'> &
  Record<'kitItems' | 'kitMaxValue' | 'firstOrderDiscount' | 'freeShippingFrom', string> & { ladder: Array<{ units: string; pct: string }> }

const toForm = (o: Offer): Form => ({
  ...o, kitItems: String(o.kitItems), kitMaxValue: String(o.kitMaxValue), firstOrderDiscount: String(o.firstOrderDiscount),
  freeShippingFrom: String(o.freeShippingFrom), ladder: o.ladder.map((l) => ({ units: l.units, pct: String(l.pct) })),
})
const SEGMENTS = Object.keys(SEGMENT_LABEL) as Segment[]

/** What the business gives and at which price. The workflows and the AI agent both read it. */
export function OfferForm() {
  const toast = useToast()
  const [form, setForm] = useState<Form | null>(null)
  const [saved, setSaved] = useState('')
  const [behind, setBehind] = useState<Behind>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const show = (json: { offer: Offer; behind: Behind }) => {
    const next = toForm(json.offer)
    setForm(next)
    setSaved(JSON.stringify(next))
    setBehind(json.behind)
  }
  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/b2b/offer', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      show(json)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])
  useEffect(() => { load() }, [load])

  if (error) return <ErrorState error={error} onRetry={load} />
  if (!form) return <TableSkeleton rows={6} cols={3} />

  const dirty = JSON.stringify(form) !== saved
  const field = (key: Exclude<keyof Form, 'kit' | 'ladder'>) => ({
    value: form[key], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value }),
  })
  const number = (key: 'kitItems' | 'kitMaxValue' | 'firstOrderDiscount' | 'freeShippingFrom') => ({ ...field(key), type: 'number', min: 0, inputMode: 'decimal' as const })
  const step = (i: number, patch: Partial<Form['ladder'][number]>) => setForm({ ...form, ladder: form.ladder.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  async function save() {
    setSaving(true)
    try {
      const res = await fetch('/api/b2b/offer', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offer: form }) })
      const json = await res.json()
      if (!res.ok) return toast(json.error, 'red')
      show(json)
      toast('Offer saved')
    } catch {
      toast('Not saved: no connection. Try again.', 'red')
    } finally {
      setSaving(false)
    }
  }

  const grid = { gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }
  return (
    <div className="flex max-w-[900px] flex-col gap-3.5">
      {behind.length > 0 && (
        <Card style={{ background: 'var(--w-ambertint)' }}>
          <CardTitle title="These messages still say the old numbers" sub="Meta approves a text word for word, so it cannot change by itself. Open it, correct it and send it for approval." />
          {behind.map((b) => (
            <div key={b.title} className="flex flex-wrap items-center gap-2 py-1 text-[13px]">
              <Link href={`/flows/${b.flow.id}`} className="font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>{b.title} ›</Link>
              <span style={{ color: 'var(--w-muted)' }}>says {b.wrong.join(', ')} · {b.flow.name}</span>
            </div>
          ))}
        </Card>
      )}

      <Card>
        <CardTitle title="Free kit" sub="Who gets it and when. Workflows, the lead screen and the AI agent follow this" />
        <div className="grid gap-3" style={grid}>
          {SEGMENTS.map((s) => (
            <Select key={s} label={SEGMENT_LABEL[s]} value={form.kit[s]} onChange={(e) => setForm({ ...form, kit: { ...form.kit, [s]: e.target.value as any } })}>
              {Object.entries(KIT_RULE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          ))}
          <Input label="Products in the kit" {...number('kitItems')} />
          <Input label="Value of the kit, up to (€)" {...number('kitMaxValue')} />
        </div>
      </Card>

      <Card>
        <CardTitle title="Discounts and shipping" sub="Against the retail price" />
        <div className="grid gap-3" style={grid}>
          <Input label="First order discount (%)" {...number('firstOrderDiscount')} />
          <Input label="Free shipping from (€)" {...number('freeShippingFrom')} />
        </div>
        <div className="mb-1.5 mt-4 text-[12.5px] font-medium">Discount by units of the same product</div>
        <div className="flex flex-col gap-2">
          {form.ladder.map((l, i) => (
            <div key={i} className="flex items-center gap-2 text-[13px]">
              <Input className="w-[92px]" aria-label={`Step ${i + 1}, units`} value={l.units} onChange={(e) => step(i, { units: e.target.value })} />
              <span style={{ color: 'var(--w-muted)' }}>units</span>
              <Input className="w-[92px]" aria-label={`Step ${i + 1}, discount`} type="number" min={1} max={100} value={l.pct} onChange={(e) => step(i, { pct: e.target.value })} />
              <span style={{ color: 'var(--w-muted)' }}>%</span>
              <button aria-label={`Remove step ${i + 1}`} className="w-icon-btn flex cursor-pointer items-center border-0 bg-transparent p-1" style={{ color: 'var(--w-muted)' }} onClick={() => setForm({ ...form, ladder: form.ladder.filter((_, j) => j !== i) })}><IconX size={15} /></button>
            </div>
          ))}
          <div><Button size="sm" onClick={() => setForm({ ...form, ladder: [...form.ladder, { units: '', pct: '' }] })}><IconPlus size={12} /> Add a step</Button></div>
        </div>
        <Input className="mt-3" label="Exceptions" lang="es" {...field('ladderNote')} hint="In Spanish, for the AI agent" />
      </Card>

      <Card>
        <CardTitle title="Your business" sub="How messages and the AI agent speak about it. Write the texts in Spanish" />
        <div className="grid gap-3" style={grid}>
          <Input label="Business name" {...field('brand')} />
          <Input label="What it is, in one line" lang="es" {...field('about')} />
          <Input label="Website" {...field('site')} hint="The AI agent links to no other site" />
          <Input label="Wholesale account page" {...field('accountUrl')} />
          <Input label="Map page" {...field('mapUrl')} />
          <Input label="Language your team reads" {...field('teamLanguage')} hint="The AI explains chats and messages in it" />
        </div>
        <Textarea className="mt-3" label="Facts the AI agent may tell" rows={3} lang="es" {...field('claims')} hint="Only what is true and can be shown. Empty: it tells none" />
        <Textarea className="mt-3" label="Last lines of every automatic email" rows={3} lang="es" {...field('emailClosing')} />
      </Card>

      <div className={`flex items-center gap-2.5 py-2 ${dirty ? 'sticky -bottom-6 pb-5 max-[900px]:-bottom-[26px] max-[900px]:pb-[22px]' : ''}`} style={{ background: 'var(--w-canvas)' }}>
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={save}>Save offer</Button>
        {dirty && <Pill tone="amber">Not saved yet</Pill>}
      </div>
    </div>
  )
}
