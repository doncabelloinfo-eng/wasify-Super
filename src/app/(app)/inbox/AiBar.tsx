'use client'

import { useCallback, useEffect, useState } from 'react'
import { supabaseBrowser } from '@/lib/supabase/client'
import { Button, Toggle, relTime, useToast } from '@/components/ui'
import type { Channel } from './types'

export type AiState = {
  enabled: boolean
  mode: string
  active: boolean
  stopped: 'stop' | 'unsubscribe' | 'bounce' | 'complaint' | null
  draft: { id: string; body: string; created_at: string } | null
  handoff: { id: string; reason: string | null; summary: string | null; suggested_reply: string | null; created_at: string } | null
}

/** What the AI is doing in one chat: is it answering, what does it propose, why did it hand over. */
export function useAi(conversationId: string, channel: Channel, refreshKey: unknown) {
  const toast = useToast()
  const [state, setState] = useState<AiState | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/conversations/${conversationId}/ai?channel=${channel}`, { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setState(await res.json())
  }, [conversationId, channel])

  useEffect(() => {
    load()
  }, [load, refreshKey])

  useEffect(() => {
    const sb = supabaseBrowser()
    const sub = sb
      .channel(`ai-${conversationId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_replies', filter: `conversation_id=eq.${conversationId}` }, load)
      .subscribe()
    // Drafts arrive seconds after the message; do not depend on the socket.
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 15_000)
    return () => {
      sb.removeChannel(sub)
      clearInterval(timer)
    }
  }, [conversationId, load])

  async function setActive(active: boolean) {
    setState((s) => (s ? { ...s, active } : s))
    const res = await fetch(`/api/conversations/${conversationId}/ai`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    }).catch(() => null)
    if (!res?.ok) toast('Could not change the AI switch', 'red')
    else toast(active ? 'AI is on for this chat' : 'AI is off for this chat')
    load()
  }

  async function discard(id: string) {
    const res = await fetch(`/api/ai/replies/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'discard' }),
    }).catch(() => null)
    if (!res?.ok) toast('Could not discard the draft', 'red')
    load()
  }

  return { state, load, setActive, discard }
}

/** The switch for one chat, and what it means right now. */
export function AiSwitch({ state, channel, onChange }: { state: AiState | null; channel: Channel; onChange: (on: boolean) => void }) {
  if (!state?.enabled || state.stopped) return null
  const alone = state.active && state.mode !== 'draft' && channel !== 'email'
  return (
    <span className="flex items-center gap-1.5 text-[12px]" title={state.active ? 'Switch it off to answer this chat yourself' : 'The AI stops when a person writes or takes the chat. Switch it on to let it go on.'}>
      <Toggle checked={state.active} onChange={onChange} label={state.active ? (alone ? 'AI' : 'AI drafts') : 'AI off: a person has this chat'} />
      {alone && (
        <span className="rounded-full px-2 py-[2px] text-[11.5px] font-semibold" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>
          AI answers by itself
        </span>
      )}
    </span>
  )
}

/** Above the message box: why a person is needed, and what the AI proposes. */
export function AiNotices({ state, usedDraft, onUse, onDiscard }: {
  state: AiState | null
  /** The draft that is already in the message box. */
  usedDraft?: string
  onUse: (text: string, draftId?: string) => void
  onDiscard: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const { handoff, draft } = state ?? {}
  return (
    <>
      {handoff && (
        <div
          data-r="roomy"
          className="mb-2 rounded-[10px] border px-3 py-2 text-[12.5px] leading-relaxed"
          style={{ background: 'var(--w-ambertint)', borderColor: 'var(--w-amber-text)', color: 'var(--w-amber-text)' }}
        >
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="block w-full cursor-pointer border-0 bg-transparent p-0 text-left" style={{ color: 'inherit' }}>
            <b>Needs you: {handoff.reason ?? 'handed over'}</b> · {relTime(handoff.created_at)}
            {handoff.summary && <span className={open ? 'block max-h-40 overflow-y-auto' : 'line-clamp-2'}>{handoff.summary}</span>}
          </button>
          {handoff.suggested_reply && (
            <div className="mt-1.5">
              <Button size="sm" onClick={() => onUse(handoff.suggested_reply!)}>Use the suggested reply</Button>
            </div>
          )}
        </div>
      )}

      {draft && draft.id !== usedDraft && !state?.stopped && (
        <div className="mb-2 flex items-center gap-1.5 rounded-[10px] border py-1.5 pl-3 pr-1.5 text-[12.5px]" style={{ background: 'var(--w-infotint)', borderColor: 'var(--w-border)' }}>
          <span className="min-w-0 flex-1">
            <b className="block" style={{ color: 'var(--w-info-text)' }}>AI draft ready · {relTime(draft.created_at)}</b>
            <span className="block truncate">{draft.body}</span>
          </span>
          <Button size="sm" variant="ghost" onClick={() => onDiscard(draft.id)}>Discard</Button>
          <Button size="sm" variant="primary" onClick={() => onUse(draft.body, draft.id)}>Use</Button>
        </div>
      )}
    </>
  )
}
