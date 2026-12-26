'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { IconSpark } from '@/components/icons'
import type { ChatSummary as Summary } from '@/lib/ai/assist'

const OPEN = 'wasify-summary-open'

/**
 * What the chat is about, above the messages. Made again by itself whenever
 * the contact has written something it does not cover yet.
 */
export function ChatSummary({ conversationId, newest }: {
  conversationId: string
  /** Id of the contact's latest message on screen. */
  newest: string | null
}) {
  const [data, setData] = useState<{ summary: Summary | null; stale: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(true)
  const running = useRef(false)

  useEffect(() => setOpen(localStorage.getItem(OPEN) !== '0'), [])

  const make = useCallback(async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/conversations/${conversationId}/summary`, { method: 'POST' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData({ summary: json.summary, stale: false })
    } catch (e: any) {
      setError(e.message || 'No summary right now')
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [conversationId])

  useEffect(() => {
    if (!newest) return
    let gone = false
    fetch(`/api/conversations/${conversationId}/summary`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (gone || !json) return
        setData((d) => ({ summary: json.summary ?? d?.summary ?? null, stale: json.stale }))
        // Closed means not wanted right now, so it costs nothing.
        if (json.stale && open) make()
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [conversationId, newest, open, make])

  if (!data || (!data.summary && !data.stale)) return null

  const s = data.summary
  const toggle = () => {
    localStorage.setItem(OPEN, open ? '0' : '1')
    setOpen(!open)
  }

  return (
    <div data-r="roomy" className="px-4 py-2 text-[12.5px] leading-relaxed" style={{ background: 'var(--w-infotint)', borderBottom: '1px solid var(--w-border)' }}>
      <div className="flex items-center gap-2">
        <button onClick={toggle} aria-expanded={open} className="flex flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-[12px] font-bold" style={{ color: '#2563EB' }}>
          <IconSpark size={15} /> AI summary {open ? '▾' : '▸'}
        </button>
        {busy ? (
          <span className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>Reading the chat…</span>
        ) : open && (
          <button onClick={make} className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-semibold" style={{ color: '#2563EB' }}>Refresh</button>
        )}
      </div>
      {open && (
        <div className="max-h-40 overflow-y-auto" style={{ opacity: busy && s ? 0.55 : 1 }}>
          {error && <div style={{ color: '#DC2626' }}>{error}</div>}
          {s?.new_message && <div className="mt-0.5"><b>New message:</b> {s.new_message}</div>}
          {s?.summary && <div className="mt-0.5"><b>So far:</b> {s.summary}</div>}
          {s?.next_step && <div className="mt-0.5"><b>Next:</b> {s.next_step}</div>}
        </div>
      )}
    </div>
  )
}
