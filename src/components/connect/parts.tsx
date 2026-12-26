'use client'

import { useState } from 'react'
import type { Check } from '@/lib/checks'
import { Button, useToast } from '@/components/ui'

/** Calls an API route. On a refusal it says why, and answers null. */
export function useCall() {
  const toast = useToast()
  const [busy, setBusy] = useState('')
  async function call(key: string, url: string, init: { method?: string; body?: unknown } = {}): Promise<any | null> {
    setBusy(key)
    try {
      const res = await fetch(url, {
        method: init.method ?? 'GET', cache: 'no-store',
        ...(init.body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
      })
      const json = await res.json()
      if (res.ok) return json
      toast(json.error ?? 'That did not work', 'red')
    } catch {
      toast('No connection. Try again.', 'red')
    } finally {
      setBusy('')
    }
    return null
  }
  return { busy, call, toast }
}

const LOOK = {
  ok: { sign: '✓', word: 'Works', color: 'var(--w-green-text)' },
  problem: { sign: '✕', word: 'Problem', color: 'var(--w-error-text)' },
  todo: { sign: '•', word: 'Not done yet', color: 'var(--w-amber-text)' },
}

export function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-[13px] leading-snug">
          <span className="w-4 shrink-0 text-center font-bold" style={{ color: LOOK[c.state].color }}>
            <span aria-hidden>{LOOK[c.state].sign}</span><span className="sr-only">{LOOK[c.state].word}:</span>
          </span>
          <span className="min-w-0 break-words">
            <b>{c.label}</b>
            <span className="block" style={{ color: 'var(--w-muted)' }}>{c.detail}</span>
            {c.fix && <span className="block">{c.state === 'problem' ? <b>Fix: </b> : null}{c.fix}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** A value that has to be pasted somewhere else. */
export function CopyField({ label, value, missing = 'Not known yet' }: { label: string; value: string | null | undefined; missing?: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value!)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast('Copying is blocked here. Select the text and copy it.', 'red')
    }
  }
  return (
    <div>
      <div className="mb-1 text-[12.5px] font-medium">{label}</div>
      <div className="flex items-start gap-2">
        <code
          className="min-w-0 flex-1 break-all rounded-lg px-2.5 py-2 text-[12px] leading-relaxed"
          style={{ background: 'var(--w-canvas)', color: value ? undefined : 'var(--w-muted)', fontFamily: value ? "'JetBrains Mono', monospace" : undefined }}
        >
          {value || missing}
        </code>
        <Button disabled={!value} onClick={copy} aria-label={`Copy: ${label}`}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  )
}

export function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="flex gap-3 border-t pt-4" style={{ borderColor: 'var(--w-border)' }}>
      <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold" style={{ background: 'var(--w-greentint)', color: 'var(--w-green-text)' }}>{n}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-3 text-[13px] leading-relaxed">
        <h3 className="m-0 pt-0.5 text-[13.5px] font-semibold">{title}</h3>
        {children}
      </div>
    </section>
  )
}

/** The steps, folded away once everything runs. Finishing a step never folds the ones after it. */
export function Guide({ title, open, children }: { title: string; open: boolean; children: React.ReactNode }) {
  const [start] = useState(open)
  return (
    <details open={start} className="mt-4 border-t pt-3" style={{ borderColor: 'var(--w-border)' }}>
      <summary className="min-h-10 cursor-pointer py-2 text-[13px] font-semibold">{title}</summary>
      <div className="flex flex-col gap-4 pt-1">{children}</div>
    </details>
  )
}
