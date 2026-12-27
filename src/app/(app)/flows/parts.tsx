'use client'

import { useEffect, useRef, useState } from 'react'
import { Select, type PillTone } from '@/components/ui'
import {
  IconBell, IconCheck, IconChevronRight, IconClock, IconContacts, IconFlows, IconMail, IconMenu, IconPipelines, IconSegments, IconSend,
  IconSpark, IconWhatsApp, IconX,
} from '@/components/icons'
import { FIELD_LABEL, FIELD_VALUES, type NodeType, type Rule, type RuleField } from '@/lib/workflows/model'

/** Small pieces the workflow list and the builder share. */

export const STATUS_TONE: Record<string, PillTone> = { draft: 'gray', review: 'amber', active: 'green' }

const LOOK: Record<NodeType, { Icon: (p: any) => React.ReactNode; color: string }> = {
  template: { Icon: IconWhatsApp, color: '#16a34a' }, message: { Icon: IconSend, color: '#16a34a' }, email: { Icon: IconMail, color: '#2563eb' },
  buttons: { Icon: IconMenu, color: '#16a34a' }, wait: { Icon: IconClock, color: '#d97706' }, if: { Icon: IconSegments, color: '#7c3aed' },
  goto: { Icon: IconChevronRight, color: '#64748b' }, end: { Icon: IconX, color: '#64748b' }, stage: { Icon: IconPipelines, color: '#0891b2' },
  tag: { Icon: IconCheck, color: '#0891b2' }, assign: { Icon: IconContacts, color: '#db2777' }, notify: { Icon: IconBell, color: '#db2777' },
  ai: { Icon: IconSpark, color: '#db2777' },
}

export function StepIcon({ type, size = 32 }: { type: NodeType | 'trigger'; size?: number }) {
  const { Icon, color } = type === 'trigger' ? { Icon: IconFlows, color: '#2563eb' } : LOOK[type] ?? LOOK.end
  return (
    <span className="flex shrink-0 items-center justify-center rounded-lg text-white" style={{ width: size, height: size, background: color }}>
      <Icon size={Math.round(size * 0.52)} />
    </span>
  )
}

/** Three dots with what can be done. */
export function DotMenu({ label, items }: { label: string; items: Array<{ label: string; run: () => void; danger?: boolean }> }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key) }
  }, [open])
  return (
    <span ref={box} className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button
        aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className="w-icon-btn flex cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-2 py-1 text-[17px] font-bold leading-none" style={{ color: 'var(--w-muted)' }}
      >
        ⋮
      </button>
      {open && (
        <span role="menu" className="absolute right-0 top-full z-30 flex min-w-[150px] flex-col overflow-hidden rounded-lg border py-1" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', boxShadow: '0 10px 28px rgba(16,24,40,.18)' }}>
          {items.map((i) => (
            <button key={i.label} role="menuitem" onClick={() => { setOpen(false); i.run() }} className="cursor-pointer border-0 bg-transparent px-3.5 py-2 text-left text-[13px]" style={{ color: i.danger ? 'var(--w-error-text)' : 'var(--w-text)' }}>
              {i.label}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

/** Conditions: "Type of business is Salon or Shop". */
export function Rules({ rules, tags, onChange }: { rules: Rule[]; tags: Array<{ id: string; name: string }>; onChange: (rules: Rule[]) => void }) {
  const put = (i: number, patch: Partial<Rule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <div className="flex flex-col gap-2">
      {rules.map((r, i) => {
        const values = r.field === 'tag' ? tags.map((t) => ({ value: t.id, label: t.name })) : FIELD_VALUES[r.field]
        return (
          <div key={i} className="rounded-lg border p-2.5" style={{ borderColor: 'var(--w-border)', background: 'var(--w-card2)' }}>
            <div className="flex items-center gap-1.5">
              <Select className="min-w-0 flex-1" aria-label="Condition" value={r.field} onChange={(e) => put(i, { field: e.target.value as RuleField, values: [] })}>
                {Object.entries(FIELD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
              <Select className="w-[84px]" aria-label="Is or is not" value={r.not ? 'not' : 'is'} onChange={(e) => put(i, { not: e.target.value === 'not' })}>
                <option value="is">is</option>
                <option value="not">is not</option>
              </Select>
              <button aria-label="Remove this condition" className="w-icon-btn flex cursor-pointer items-center border-0 bg-transparent p-1" style={{ color: 'var(--w-muted)' }} onClick={() => onChange(rules.filter((_, j) => j !== i))}><IconX size={14} /></button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {values.map((v) => <Chip key={v.value} on={r.values.includes(v.value)} onClick={() => put(i, { values: r.values.includes(v.value) ? r.values.filter((x) => x !== v.value) : [...r.values, v.value] })}>{v.label}</Chip>)}
              {!values.length && <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>There are no tags yet</span>}
            </div>
          </div>
        )
      })}
      <TextButton onClick={() => onChange([...rules, { field: 'segment', values: [] }])}>+ Add a condition</TextButton>
    </div>
  )
}

export const Chip = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button
    type="button" aria-pressed={on} onClick={onClick} className="cursor-pointer rounded-full border px-2.5 py-[3px] text-[12px] font-medium" style={{
      background: on ? 'var(--w-btn)' : 'var(--w-card)', color: on ? '#fff' : 'var(--w-muted)', borderColor: on ? 'var(--w-btn)' : 'var(--w-border)', minHeight: 30,
    }}
  >
    {children}
  </button>
)

export const TextButton = ({ onClick, children, disabled }: { onClick: () => void; children: React.ReactNode; disabled?: boolean }) => (
  <button type="button" disabled={disabled} onClick={onClick} className="cursor-pointer self-start border-0 bg-transparent p-0 text-[12.5px] font-semibold disabled:opacity-50" style={{ color: 'var(--w-green-text)', minHeight: 28 }}>{children}</button>
)

export async function call(url: string, method = 'GET', body?: unknown): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  } catch {
    throw new Error('No connection. Try again.')
  }
  const json = await res.json().catch(() => ({ error: 'The server did not answer properly. Try again.' }))
  if (!res.ok) throw Object.assign(new Error(json.error ?? 'That did not work'), { issues: json.issues })
  return json
}
