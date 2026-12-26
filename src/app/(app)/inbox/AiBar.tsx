'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { supabaseBrowser } from '@/lib/supabase/client'
import { Button, Pill, Toggle, relTime } from '@/components/ui'

type State = {
  enabled: boolean
  mode: string
  active: boolean
  draft: { id: string; body: string; created_at: string } | null
  handoff: { id: string; reason: string | null; summary: string | null; suggested_reply: string | null; created_at: string } | null
  lead: { id: string; stage: string; segment: string | null } | null
}

/**
 * The strip above the message box: is the AI answering this chat, what is it
 * proposing, and why did it hand the chat over.
 */
export function AiBar({
  conversationId,
  channel,
  refreshKey,
  onUse,
  onSent,
  onToast,
}: {
  conversationId: string
  channel: 'whatsapp' | 'email'
  /** Changes whenever the thread does, so the bar never describes an old chat. */
  refreshKey: number
  onUse: (text: string) => void
  onSent: () => void
  onToast: (text: string, tone?: 'red') => void
}) {
  const [state, setState] = useState<State | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/conversations/${conversationId}/ai?channel=${channel}`, { cache: 'no-store' })
    if (res.ok) setState(await res.json())
  }, [conversationId, channel])

  useEffect(() => {
    setState(null)
  }, [conversationId, channel])

  useEffect(() => {
    load()
  }, [load, refreshKey])

  useEffect(() => {
    const sb = supabaseBrowser()
    const channel = sb
      .channel(`ai-${conversationId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_replies', filter: `conversation_id=eq.${conversationId}` }, load)
      .subscribe()
    // Drafts arrive seconds after the message; do not depend on the socket.
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 15_000)
    return () => {
      sb.removeChannel(channel)
      clearInterval(timer)
    }
  }, [conversationId, load])

  // A new draft replaces the text; a refresh of the same one keeps the edits.
  const draftId = state?.draft?.id
  useEffect(() => {
    setText(state?.draft?.body ?? '')
  }, [draftId])

  async function decide(action: 'send' | 'discard') {
    if (!state?.draft || busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/ai/replies/${state.draft.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, body: text }),
      })
      const json = await res.json()
      if (!res.ok) onToast(json.error ?? 'Could not send', 'red')
      else if (action === 'send') {
        onToast('Reply sent')
        onSent()
      }
    } catch {
      onToast('Network error', 'red')
    } finally {
      setBusy(false)
      load()
    }
  }

  async function setActive(active: boolean) {
    setState((s) => (s ? { ...s, active } : s))
    const res = await fetch(`/api/conversations/${conversationId}/ai`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    })
    if (!res.ok) onToast('Could not change the AI switch', 'red')
    else onToast(active ? 'AI is on for this chat' : 'AI is off for this chat')
    load()
    onSent()
  }

  if (!state || (!state.enabled && !state.handoff && !state.lead)) return null

  return (
    <div className="mb-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
        {state.enabled && (
          <Toggle checked={state.active} onChange={setActive} label={state.active ? 'AI on in this chat' : 'AI off in this chat'} />
        )}
        {state.enabled && state.active && (state.mode === 'draft' || channel === 'email') && <Pill tone="blue">Drafts only</Pill>}
        {state.lead && (
          <Link href={`/leads?id=${state.lead.id}`} className="ml-auto text-[12px] font-semibold no-underline" style={{ color: '#16A34A' }}>
            Open lead ›
          </Link>
        )}
      </div>

      {state.handoff && (
        <div
          data-r="roomy"
          className="max-h-44 overflow-y-auto rounded-[10px] border px-3 py-2.5 text-[12.5px] leading-relaxed"
          style={{ background: 'var(--w-ambertint)', borderColor: '#FDE68A', color: '#92400E' }}
        >
          <div className="font-semibold">
            Needs you: {state.handoff.reason ?? 'handed over'} · {relTime(state.handoff.created_at)}
          </div>
          {state.handoff.summary && <div className="mt-0.5">{state.handoff.summary}</div>}
          {state.handoff.suggested_reply && (
            <div className="mt-2">
              <Button size="sm" onClick={() => onUse(state.handoff!.suggested_reply!)}>
                Use the suggested reply
              </Button>
            </div>
          )}
        </div>
      )}

      {state.draft && (
        <div className="rounded-[10px] border p-2.5" style={{ background: 'var(--w-infotint)', borderColor: 'var(--w-border)' }}>
          <div className="mb-1.5 text-[11.5px] font-semibold" style={{ color: '#2563EB' }}>
            AI draft · {relTime(state.draft.created_at)}
          </div>
          <textarea
            aria-label="AI draft"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={channel === 'email' ? 7 : 3}
            className="w-full resize-y rounded-lg border px-2.5 py-2 text-[13px] outline-none"
            style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => decide('discard')} disabled={busy}>
              Discard
            </Button>
            <Button size="sm" variant="primary" onClick={() => decide('send')} loading={busy} disabled={!text.trim()}>
              Send draft
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
