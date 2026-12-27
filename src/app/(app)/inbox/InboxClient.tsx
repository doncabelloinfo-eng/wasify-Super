'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@/lib/supabase/client'
import { appendMessage, sessionWindow, UNREAD_EVENT } from '@/lib/window'
import { avatarColors, contactAddress, contactLabel, initialsOf } from '@/lib/phone'
import { previewText } from '@/lib/preview'
import { unsentTexts } from '@/lib/unsent'
import { stageDef } from '@/lib/b2b/facts'
import { Button, Pill, relTime, useToast } from '@/components/ui'
import { IconBlock, IconChevronLeft, IconPlus, IconSearch } from '@/components/icons'
import { useBlockNumber } from '@/components/useBlockNumber'
import type { Agent, MessageTemplate } from '@/lib/types'
import { ChatSummary } from './ChatSummary'
import { Composer } from './Composer'
import { ContactPanel } from './ContactPanel'
import { MessageBubble, needsDivider } from './MessageBubble'
import { NewChatModal } from './NewChat'
import { TemplatePickerModal } from './TemplatePicker'
import type { Channel, Conv, Msg, QuickReply } from './types'

const FILTERS = ['Needs you', 'Unread', 'All'] as const
const MORE = ['Open', 'Pending', 'Closed', 'Blocked'] as const
/** Only means something when more than one person answers. */
const TEAM = ['Unassigned', 'Mine'] as const
type Filter = (typeof FILTERS)[number] | (typeof MORE)[number] | (typeof TEAM)[number]

const CHANNELS: Array<[Channel, string]> = [['whatsapp', 'WhatsApp'], ['email', 'Email']]

const NEEDS = { person: 'Waiting for you', draft: 'Draft ready', verify: 'To verify' } as const

/** Notes are about the person, so they show in both of their threads. */
const inThread = (m: Msg, channel: Channel) => m.is_internal_note || (m.channel ?? 'whatsapp') === channel

export function InboxClient({
  agents,
  selfAgentId,
  cannedReplies,
  templates,
  emailReady,
  aiReady,
  voiceReady,
}: {
  agents: Agent[]
  selfAgentId: string | null
  cannedReplies: QuickReply[]
  templates: MessageTemplate[]
  emailReady: boolean
  /** Claude has a key: summaries and AI writing work. */
  aiReady: boolean
  /** Speech to text has a key: voice notes and the microphone work. */
  voiceReady: boolean
}) {
  const toast = useToast()
  const block = useBlockNumber()

  // The address says what is open (/inbox?c=<chat>&ch=email&info=1), so alerts
  // can link to a chat and Back on a phone goes from the chat to the list.
  const params = useSearchParams()
  const channel: Channel = params.get('ch') === 'email' ? 'email' : 'whatsapp'
  const activeId = params.get('c')
  const pane = !activeId ? 'list' : params.get('info') ? 'info' : 'thread'
  const [unread, setUnread] = useState<Record<Channel, number>>({ whatsapp: 0, email: 0 })
  const [convs, setConvs] = useState<Conv[] | null>(null)
  const [messages, setMessages] = useState<Msg[]>([])
  const [loadingThread, setLoadingThread] = useState(false)
  const [filter, setFilter] = useState<Filter>('All')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  /** Text waiting in chats that are not on screen. */
  const [unsent, setUnsent] = useState<Record<string, string>>({})

  /** One thing at a time on a phone; without the side panel on a small PC screen. */
  const [compact, setCompact] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [newChatOpen, setNewChatOpen] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const atNewest = useRef(true)
  /** Blocks a second click firing another REAL send before the first returns. */
  const sendingTemplateRef = useRef(false)
  /** What is on screen NOW, for answers that arrive after a switch. */
  const activeIdRef = useRef<string | null>(null)
  const channelRef = useRef<Channel>(channel)
  const started = useRef(false)
  /** Steps taken inside the inbox, so the arrow on screen can go back the same way. */
  const steps = useRef(0)

  /* ------------------------------ layout ------------------------------ */

  useEffect(() => {
    const phone = window.matchMedia('(max-width: 900px)')
    const small = window.matchMedia('(max-width: 1300px)')
    const apply = () => {
      setCompact(phone.matches)
      setNarrow(small.matches)
    }
    apply()
    phone.addEventListener('change', apply)
    small.addEventListener('change', apply)
    return () => {
      phone.removeEventListener('change', apply)
      small.removeEventListener('change', apply)
    }
  }, [])

  /* ---------------------------- data loads ---------------------------- */

  const loadConversations = useCallback(async () => {
    const shown = channelRef.current
    const keep = activeIdRef.current
    const res = await fetch(`/api/conversations?limit=200&channel=${shown}${keep ? `&with=${keep}` : ''}`, { cache: 'no-store' }).catch(() => null)
    // No connection: what is on screen stays, and it loads again by itself.
    if (!res) return
    const json = await res.json()
    if (shown !== channelRef.current) return
    if (!res.ok) {
      toast(json.error ?? 'Could not load conversations', 'red')
      return
    }
    setConvs(json.conversations ?? [])
    setUnread(json.unread)
    window.dispatchEvent(new CustomEvent(UNREAD_EVENT, { detail: json.unread }))
  }, [toast])

  const loadThread = useCallback(async (id: string) => {
    const shown = channelRef.current
    setLoadingThread(true)
    try {
      const res = await fetch(`/api/conversations/${id}/messages?channel=${shown}`, { cache: 'no-store' })
      const json = await res.json()
      if (res.ok && activeIdRef.current === id && channelRef.current === shown) setMessages(json.messages ?? [])
    } finally {
      setLoadingThread(false)
    }
  }, [])

  /** Everything on this screen opens through its address. */
  const go = useCallback((id: string | null, on: Channel, { step = false, info = false } = {}) => {
    const q = new URLSearchParams({ ...(id ? { c: id } : {}), ...(on === 'email' ? { ch: 'email' } : {}), ...(info ? { info: '1' } : {}) }).toString()
    if (step) steps.current++
    window.history[step ? 'pushState' : 'replaceState'](null, '', `/inbox${q ? `?${q}` : ''}`)
  }, [])

  const openConversation = useCallback(
    // On a phone a chat covers the list, so it is a step Back can undo.
    (id: string) => go(id, channelRef.current, { step: compact }),
    [go, compact]
  )

  /** The arrow on screen. A chat opened from an alert has nothing to go back to. */
  function back() {
    if (steps.current > 0) window.history.back()
    else go(pane === 'info' ? activeId : null, channel)
  }

  useEffect(() => {
    const onBack = () => (steps.current = Math.max(0, steps.current - 1))
    window.addEventListener('popstate', onBack)
    return () => window.removeEventListener('popstate', onBack)
  }, [])

  useEffect(() => {
    const first = !started.current
    const switched = channel !== channelRef.current
    if (!first && !switched && activeId === activeIdRef.current) return
    started.current = true
    activeIdRef.current = activeId
    channelRef.current = channel
    setMessages([])
    setUnsent(unsentTexts(channel))
    if (switched) {
      setConvs(null)
      setSelected(new Set())
    }
    if (first || switched) loadConversations()
    if (!activeId) return
    loadThread(activeId).then(() => {
      // Clear the badge locally, then persist + send the read receipt.
      setConvs((prev) => prev?.map((c) => (c.id === activeId ? { ...c, [channel === 'email' ? 'email_unread' : 'unread_count']: 0 } : c)) ?? prev)
      return fetch(`/api/conversations/${activeId}/read?channel=${channel}`, { method: 'POST' }).then(loadConversations)
    }).catch(() => {})
  }, [activeId, channel, loadThread, loadConversations])

  /* ------------------------------ realtime ---------------------------- */

  useEffect(() => {
    const stop = listen('inbox', (c) => c
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, () => {
        loadConversations()
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        const m = payload.new as Msg
        setMessages((prev) => (m.conversation_id === activeIdRef.current && inThread(m, channelRef.current) ? appendMessage(prev, m) : prev))
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (payload) => {
        const m = payload.new as Msg
        setMessages((prev) => prev.map((p) => (p.id === m.id ? { ...p, ...m } : p)))
      }))

    // Reconnect / tab-visible resync so a dropped socket never silently stales.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        loadConversations()
        if (activeIdRef.current) loadThread(activeIdRef.current)
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loadConversations, loadThread])

  useEffect(() => {
    atNewest.current = true
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [messages.length, activeId])

  // The summary, a draft or the keyboard takes room from the chat, and photos
  // and voice notes grow while they load. Whoever is at the newest message
  // stays there; whoever scrolled up is left alone.
  const chatOpen = !!activeId && !!convs
  useEffect(() => {
    const box = scrollRef.current
    const thread = threadRef.current
    if (!box || !thread) return
    // Only a move upwards leaves the newest message. A scroll event can also
    // arrive after the content has grown, and that is not the reader moving.
    let last = box.scrollTop
    const onScroll = () => {
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 60
      if (near) atNewest.current = true
      else if (box.scrollTop < last) atNewest.current = false
      last = box.scrollTop
    }
    const watch = new ResizeObserver(() => {
      if (atNewest.current) box.scrollTop = box.scrollHeight
    })
    watch.observe(box)
    watch.observe(thread)
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      watch.disconnect()
      box.removeEventListener('scroll', onScroll)
    }
  }, [activeId, chatOpen, pane])

  /* ----------------------------- filtering ---------------------------- */

  const filtered = useMemo(() => {
    if (!convs) return null
    const needle = search.trim().toLowerCase()
    const digits = search.replace(/\D/g, '')

    const matching = convs.filter((c) => {
      // Out of the way until somebody looks for them. Their emails are another matter.
      const blocked = channel === 'whatsapp' && !!c.contacts?.is_blocked
      if (filter === 'Blocked' ? !blocked : blocked && !needle) return false
      if (filter === 'Needs you' && !c.needs) return false
      if (filter === 'Unread' && !(channel === 'email' ? c.email_unread : c.unread_count)) return false
      if (filter === 'Unassigned' && c.assigned_to) return false
      if (filter === 'Mine' && c.assigned_to !== selfAgentId) return false
      if (filter === 'Open' && c.status !== 'open') return false
      if (filter === 'Pending' && c.status !== 'pending') return false
      if (filter === 'Closed' && c.status !== 'closed') return false

      if (!needle) return true
      return (
        c.contacts?.name?.toLowerCase().includes(needle) ||
        c.lead?.business_name?.toLowerCase().includes(needle) ||
        c.contacts?.email?.toLowerCase().includes(needle) ||
        (digits.length >= 3 && c.contacts?.phone?.includes(digits)) ||
        (channel === 'email' ? c.email_last_text : c.last_message_text)?.toLowerCase().includes(needle)
      )
    })
    // Whoever waits for the team stands first; within that, newest first.
    return needle ? matching : matching.sort((a, b) => Number(!!b.needs) - Number(!!a.needs))
  }, [convs, filter, search, selfAgentId, channel])
  const needing = convs?.filter((c) => c.needs).length ?? 0

  const active = convs?.find((c) => c.id === activeId) ?? null
  const activeColors = avatarColors(active?.contacts?.phone || active?.id || '')
  const byEmail = channel === 'email'
  const newestIn = [...messages].reverse().find((m) => m.sender_type === 'customer')?.id ?? null

  /* ------------------------------ actions ----------------------------- */

  async function sendTemplate(name: string, language: string, variables: string[], headerImage?: string) {
    if (!activeId) return

    // A ref, not state: two clicks in the same tick both read the old state
    // value and both get through. This is a REAL WhatsApp message — a double
    // click used to send the customer the same template twice.
    if (sendingTemplateRef.current) return
    sendingTemplateRef.current = true

    try {
      const res = await fetch(`/api/conversations/${activeId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'template',
          template_name: name,
          template_language: language,
          variables,
          header_image_url: headerImage || undefined,
        }),
      })
      const json = await res.json()

      if (!res.ok) {
        toast(json.error ?? 'Template send failed', 'red')
        return
      }

      setTemplateOpen(false)
      // Realtime already delivered this row — appending it again is what put
      // every template in the thread twice.
      setMessages((prev) => appendMessage(prev, json.message))
      toast('Template sent')
      loadConversations()
    } catch (e: any) {
      toast(e?.message ?? 'Network error while sending', 'red')
    } finally {
      sendingTemplateRef.current = false
    }
  }

  async function setStatus(status: string) {
    if (!activeId) return
    const res = await fetch(`/api/conversations/${activeId}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => null)
    if (!res?.ok) toast('Could not change it. Try again.', 'red')
    else toast(status === 'closed' ? 'Conversation closed' : `Marked ${status}`)
    loadConversations()
  }

  async function setBlocked(c: Conv, on: boolean) {
    if (await block(c.contacts!.phone, on, c.contacts!.name)) loadConversations()
  }

  async function assign(agentId: string | null) {
    if (!activeId) return
    const res = await fetch(`/api/conversations/${activeId}/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId }),
    }).catch(() => null)
    const agent = agents.find((a) => a.id === agentId)
    if (!res?.ok) toast('Could not assign it. Try again.', 'red')
    else toast(agent ? `Assigned to ${agent.name}` : 'Unassigned')
    loadConversations()
  }

  async function bulk(action: 'assign' | 'close') {
    const ids = [...selected]
    if (!ids.length) return
    await fetch('/api/conversations/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, action, agent_id: action === 'assign' ? selfAgentId : undefined }),
    })
    toast(action === 'close' ? 'Selected conversations closed' : `${ids.length} conversations assigned`)
    setSelected(new Set())
    loadConversations()
  }

  /* ------------------------------- render ------------------------------ */

  const showList = !compact || pane === 'list'
  // On a small PC screen the customer takes the place of the chat; the list stays.
  const showInfo = narrow ? pane === 'info' : true
  const showThread = compact ? pane === 'thread' : !(narrow && pane === 'info' && active)

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      {/* ---------------------------- LIST ---------------------------- */}
      {showList && (
        <div
          className="flex flex-col"
          style={{
            width: compact ? '100%' : 320,
            minWidth: compact ? 0 : 320,
            background: 'var(--w-card)',
            borderRight: '1px solid var(--w-border)',
          }}
        >
          <div className="flex items-center justify-between px-3.5 pb-2 pt-3.5">
            <div className="text-[17px] font-bold" style={{ fontFamily: "'Manrope', sans-serif" }}>
              Inbox
            </div>
            {selected.size > 0 ? (
              <div className="flex gap-1.5">
                <Button size="sm" onClick={() => bulk('assign')}>
                  Assign
                </Button>
                <Button size="sm" onClick={() => bulk('close')}>
                  Close
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="primary" onClick={() => setNewChatOpen(true)}>
                <IconPlus size={13} /> New
              </Button>
            )}
          </div>

          <div className="px-3.5 pb-2.5" role="tablist" aria-label="Inbox">
            <div className="flex rounded-lg p-0.5" style={{ background: 'var(--w-canvas)', border: '1px solid var(--w-border)' }}>
              {CHANNELS.map(([key, label]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={channel === key}
                  onClick={() => key !== channel && go(null, key)}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 py-1.5 text-[12.5px] font-semibold"
                  style={{
                    background: channel === key ? 'var(--w-card)' : 'transparent',
                    color: channel === key ? 'var(--w-text)' : 'var(--w-muted)',
                    boxShadow: channel === key ? '0 1px 2px rgba(16,24,40,.12)' : 'none',
                  }}
                >
                  {label}
                  {unread[key] > 0 && (
                    <span className="rounded-full px-[6px] py-px text-[10.5px] font-bold text-white" style={{ background: 'var(--w-btn)' }}>
                      {unread[key] > 99 ? '99+' : unread[key]}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="px-3.5 pb-2">
            <div
              className="w-field flex items-center gap-2 rounded-lg border px-3 py-[7px]"
              style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)' }}
            >
              <IconSearch size={14} style={{ color: 'var(--w-muted)' }} />
              <input
                type="search"
                aria-label="Search conversations"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search conversations"
                className="min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
              />
            </div>
          </div>

          <div className="flex gap-1.5 px-3.5 pb-2.5">
            {FILTERS.map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className="cursor-pointer whitespace-nowrap rounded-full border px-2.5 py-[3px] text-[12px] font-medium"
                style={{
                  background: filter === f ? 'var(--w-btn)' : 'var(--w-card)',
                  color: filter === f ? '#fff' : 'var(--w-muted)',
                  borderColor: filter === f ? 'var(--w-btn)' : 'var(--w-border)',
                }}
              >
                {f}{f === 'Needs you' && needing > 0 ? ` (${needing})` : ''}
              </button>
            ))}
            <select
              aria-label="More filters"
              value={(FILTERS as readonly string[]).includes(filter) ? '' : filter}
              onChange={(e) => setFilter((e.target.value || 'All') as Filter)}
              className="ml-auto min-w-0 cursor-pointer rounded-full border px-2 py-[3px] text-[12px] font-medium"
              style={(FILTERS as readonly string[]).includes(filter)
                ? { background: 'var(--w-card)', color: 'var(--w-muted)', borderColor: 'var(--w-border)' }
                : { background: 'var(--w-btn)', color: '#fff', borderColor: 'var(--w-btn)' }}
            >
              <option value="">More</option>
              {[...(agents.length > 1 ? TEAM : []), ...MORE].map((f) => <option key={f}>{f}</option>)}
            </select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {filtered === null && (
              <div className="flex flex-col gap-2 p-3.5">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="w-skel" style={{ height: 54 }} />
                ))}
              </div>
            )}

            {filtered?.length === 0 && (
              <div className="px-5 py-10 text-center text-[13px]" style={{ color: 'var(--w-muted)' }}>
                {filter === 'Needs you' && !search
                  ? 'Nobody is waiting for you.'
                  : search || filter !== 'All'
                  ? 'No conversations match this filter.'
                  : byEmail
                    ? 'No emails yet. Emails you send or receive appear here, including the ones a workflow sends.'
                    : 'No conversations yet. They appear here the moment someone messages your WhatsApp number.'}
              </div>
            )}

            {filtered?.map((c) => {
              const isActive = c.id === activeId
              const colors = avatarColors(c.contacts?.phone || c.id)
              const w = sessionWindow(c.last_inbound_at)
              const waiting = byEmail ? c.email_unread : c.unread_count
              const typed = isActive ? '' : unsent[c.id]
              // Two people can share a first name: the business tells them apart, else the number.
              const who = c.lead?.business_name || (c.contacts?.name && !byEmail && c.contacts.phone ? `… ${c.contacts.phone.slice(-3)}` : null)

              return (
                <div
                  key={c.id}
                  role="button"
                  tabIndex={0}
                  aria-current={isActive || undefined}
                  onClick={() => openConversation(c.id)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      openConversation(c.id)
                    }
                  }}
                  className="flex cursor-pointer gap-2.5 px-3.5 py-[11px]"
                  style={{
                    borderBottom: '1px solid var(--w-border)',
                    borderLeft: `3px solid ${isActive ? '#16A34A' : 'transparent'}`,
                    background: isActive ? 'var(--w-greentint)' : 'transparent',
                  }}
                >
                  <input
                    type="checkbox"
                    data-r="hide"
                    aria-label={`Select ${contactLabel(c.contacts)}`}
                    checked={selected.has(c.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      setSelected((prev) => {
                        const next = new Set(prev)
                        e.target.checked ? next.add(c.id) : next.delete(c.id)
                        return next
                      })
                    }}
                    className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer"
                    style={{ accentColor: '#16A34A' }}
                  />
                  <span
                    className="flex h-9 w-9 min-w-9 items-center justify-center rounded-full text-[12px] font-bold"
                    style={{ background: colors.bg, color: colors.fg }}
                  >
                    {initialsOf(c.contacts?.name || c.contacts?.email, c.contacts?.phone)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[13.5px] font-semibold">{contactLabel(c.contacts)}</span>
                      <span className="shrink-0 text-[11px]" style={{ color: 'var(--w-muted)' }}>
                        {relTime(byEmail ? c.email_last_at : c.last_message_at)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[12px]" style={{ color: 'var(--w-muted)' }}>
                        {typed ? <><b style={{ color: 'var(--w-error-text)' }}>Not sent:</b> {typed}</> : previewText(byEmail ? c.email_last_text : c.last_message_text) || 'No messages yet'}
                      </span>
                      {waiting > 0 && (
                        <span
                          className="shrink-0 rounded-full px-[6px] py-px text-[10.5px] font-bold text-white"
                          style={{ background: 'var(--w-btn)' }}
                          aria-label={`${waiting} unread`}
                        >
                          {waiting}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                      {c.needs && <Pill tone="amber">{NEEDS[c.needs]}</Pill>}
                      {(who || c.lead) && (
                        <span className="min-w-0 max-w-full truncate">
                          {[who, c.lead && stageDef(c.lead.stage)?.name].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      {!byEmail && w.open && <span title="Time left to answer without a template" style={{ color: 'var(--w-green-text)' }}>⏱ {w.label}</span>}
                      {(c.labels ?? []).slice(0, 2).map((l) => (
                        <span
                          key={l}
                          className="rounded px-1.5 py-px text-[10px] font-semibold"
                          style={{ background: 'var(--w-infotint)', color: 'var(--w-info-text)' }}
                        >
                          {l}
                        </span>
                      ))}
                    </span>
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* --------------------------- THREAD --------------------------- */}
      {showThread && (
        <div className="flex min-w-0 flex-1 flex-col" style={{ background: 'var(--w-chatbg)' }}>
          {!active ? (
            <div className="flex flex-1 items-center justify-center px-6 text-center">
              {activeId && !convs ? (
                <div className="text-[13px]" style={{ color: 'var(--w-muted)' }}>Opening the chat…</div>
              ) : (
                <div>
                  <div className="text-[15px] font-semibold">{activeId ? 'This chat is not here any more' : 'Select a conversation'}</div>
                  <div className="mt-1 text-[13px]" style={{ color: 'var(--w-muted)' }}>
                    {activeId ? <Button size="sm" onClick={back}>Back to the inbox</Button> : 'Pick a chat on the left, or start a new one.'}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <div
                className={`flex min-h-[54px] items-center gap-2.5 px-4 py-2 ${compact ? 'pl-2' : ''}`}
                style={{ background: 'var(--w-card)', borderBottom: '1px solid var(--w-border)' }}
              >
                {compact && (
                  <button
                    onClick={back}
                    aria-label="Back to the list"
                    className="w-icon-btn flex cursor-pointer items-center justify-center border-0 bg-transparent p-1"
                    style={{ color: 'var(--w-muted)' }}
                  >
                    <IconChevronLeft size={22} />
                  </button>
                )}
                <span
                  data-r="hide"
                  className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full text-[12px] font-bold"
                  style={{ background: activeColors.bg, color: activeColors.fg }}
                >
                  {initialsOf(active.contacts?.name || active.contacts?.email, active.contacts?.phone)}
                </span>
                <button
                  onClick={() => narrow && go(active.id, channel, { step: true, info: true })}
                  tabIndex={narrow ? 0 : -1}
                  title={narrow ? 'Show the customer' : undefined}
                  className="min-w-0 flex-1 border-0 bg-transparent p-0 text-left"
                  style={{ color: 'var(--w-text)', cursor: narrow ? 'pointer' : 'default' }}
                >
                  <span className="block truncate text-[14.5px] font-bold">{contactLabel(active.contacts)}</span>
                  <span className="block truncate text-[12px]" style={{ color: 'var(--w-muted)' }}>
                    {[active.lead?.business_name, active.lead && stageDef(active.lead.stage)?.name, compact && active.lead ? null : byEmail ? active.contacts?.email : contactAddress(active.contacts)].filter(Boolean).join(' · ')}
                  </span>
                </button>

                {active.lead && (
                  <Link href={`/leads?id=${active.lead.id}`} data-r="hide" className="whitespace-nowrap text-[12.5px] font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>
                    Open lead ›
                  </Link>
                )}
                {(byEmail ? active.contacts?.phone : active.contacts?.email) && (
                  <button
                    onClick={() => go(active.id, byEmail ? 'whatsapp' : 'email')}
                    className="cursor-pointer whitespace-nowrap border-0 bg-transparent text-[12.5px] font-semibold"
                    style={{ color: 'var(--w-green-text)' }}
                  >
                    {byEmail ? 'WhatsApp' : 'Email'} ›
                  </button>
                )}

                {agents.length > 1 && <select
                  aria-label="Who answers this chat"
                  value={active.assigned_to ?? ''}
                  onChange={(e) => assign(e.target.value || null)}
                  data-r="roomy"
                  className="min-w-0 max-w-[110px] cursor-pointer rounded-lg border px-2 py-1 text-[12px]"
                  style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
                >
                  <option value="">Unassigned</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>}

                <select
                  aria-label="Status of the chat"
                  value={active.status}
                  onChange={(e) => setStatus(e.target.value)}
                  data-r="roomy"
                  className="cursor-pointer rounded-lg border px-2 py-1 text-[12px]"
                  style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
                >
                  <option value="open">Open</option>
                  <option value="pending">Pending</option>
                  <option value="closed">Closed</option>
                </select>

                {!byEmail && active.contacts?.phone && !active.contacts.is_blocked && (
                  <button
                    onClick={() => setBlocked(active, true)}
                    aria-label="Block this number" title="Block this number"
                    className="w-icon-btn flex shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-1"
                    style={{ color: 'var(--w-muted)' }}
                  >
                    <IconBlock size={18} />
                  </button>
                )}

                {narrow && !compact && (
                  <button
                    onClick={() => go(active.id, channel, { step: true, info: true })}
                    className="cursor-pointer whitespace-nowrap border-0 bg-transparent text-[12px] font-semibold"
                    style={{ color: 'var(--w-green-text)' }}
                  >
                    Customer ›
                  </button>
                )}
              </div>

              {aiReady && <ChatSummary key={active.id} conversationId={active.id} newest={newestIn} />}

              <div ref={scrollRef} className={`w-chat-canvas min-h-0 flex-1 overflow-y-auto py-[18px] ${compact ? 'px-3' : 'px-[22px]'}`}>
                {loadingThread && messages.length === 0 && (
                  <div className="flex flex-col gap-2">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <div
                        key={i}
                        className="w-skel"
                        style={{ height: 38, width: `${40 + (i % 3) * 15}%`, marginLeft: i % 2 ? 'auto' : 0 }}
                      />
                    ))}
                  </div>
                )}

                <div ref={threadRef} className="flex flex-col gap-2">
                  {messages.map((m, i) => (
                    <MessageBubble
                      key={m.id}
                      message={m}
                      showDivider={needsDivider(messages[i - 1], m)}
                      voiceReady={voiceReady}
                      onVoice={(patch) => setMessages((prev) => prev.map((p) => (p.id === m.id ? { ...p, ...patch } : p)))}
                    />
                  ))}
                </div>

              </div>

              {!byEmail && active.contacts?.is_blocked ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-[13px]" style={{ background: 'var(--w-card)', borderTop: '1px solid var(--w-border)' }}>
                  <span className="min-w-0 flex-1"><b>This number is blocked.</b> Nothing they write comes in, and nothing goes out to them.</span>
                  <Button onClick={() => setBlocked(active, false)}>Unblock</Button>
                </div>
              ) : <Composer
                key={`${active.id} ${channel}`}
                conv={active}
                channel={channel}
                messages={messages}
                setMessages={(change) => activeIdRef.current === active.id && channelRef.current === channel && setMessages(change)}
                emailReady={emailReady}
                aiReady={aiReady}
                voiceReady={voiceReady}
                quickReplies={cannedReplies}
                onTemplates={() => setTemplateOpen(true)}
                onChanged={() => {
                  if (activeIdRef.current === active.id) loadThread(active.id)
                  loadConversations()
                }}
                onUnsent={() => setUnsent(unsentTexts(channelRef.current))}
              />}
            </>
          )}
        </div>
      )}

      {/* ---------------------------- INFO ---------------------------- */}
      {showInfo && active && (
        <ContactPanel
          conversation={active}
          wide={compact || narrow}
          onBack={back}
          onToast={toast}
          onBlock={(on) => setBlocked(active, on)}
        />
      )}

      <TemplatePickerModal
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        conversation={active}
        templates={templates}
        onSend={sendTemplate}
      />

      <NewChatModal
        channel={channel}
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        onCreated={async (id) => {
          setNewChatOpen(false)
          openConversation(id)
          await loadConversations()
        }}
      />
    </div>
  )
}
