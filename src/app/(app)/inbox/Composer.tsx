'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { appendMessage, sessionWindow } from '@/lib/window'
import { replySubject } from '@/lib/email/text'
import { giveBackUnsent, loadUnsent, saveUnsent, unsentKey, type Ready } from '@/lib/unsent'
import type { Written } from '@/lib/ai/assist'
import { Button, useToast } from '@/components/ui'
import { IconSend, IconSpark, IconTemplates } from '@/components/icons'
import { AiNotices, AiSwitch, useAi } from './AiBar'
import { MicButton } from './MicButton'
import type { Channel, Conv, Msg, QuickReply } from './types'

const AI_WRITING = 'wasify-ai-writing'
/** Enter pressed again out of habit must not send what the AI has only just written. */
const LOOK_FIRST_MS = 1000

const STOPPED: Record<string, string> = {
  stop: 'This person asked us to stop. Write only if they are waiting for an answer from you.',
  unsubscribe: 'This person unsubscribed from our emails. Write only if they are waiting for an answer from you.',
  bounce: 'Emails to this address come back. Ask them for the right one.',
  complaint: 'This person marked our email as spam, so nothing more can be sent to this address.',
}

/** What a text says, once it has been explained. The same text is never asked twice. */
const meanings = new Map<string, string>()

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/**
 * Everything below the messages: one text box for a reply, a note, the AI's
 * draft and the AI's writing. Mount it with a key per chat and channel.
 */
export function Composer({ conv, channel, messages, setMessages, emailReady, aiReady, voiceReady, quickReplies, onTemplates, onChanged, onUnsent }: {
  conv: Conv
  channel: Channel
  messages: Msg[]
  /** Changes the messages on screen, as long as this chat is still the one on screen. */
  setMessages: (change: (prev: Msg[]) => Msg[]) => void
  emailReady: boolean
  aiReady: boolean
  voiceReady: boolean
  quickReplies: QuickReply[]
  onTemplates: () => void
  onChanged: () => void
  /** Text was put back into a chat that is not on screen any more. */
  onUnsent: () => void
}) {
  const toast = useToast()
  const byEmail = channel === 'email'
  const key = unsentKey(conv.id, channel)

  const [saved] = useState(() => loadUnsent(key))
  const [draft, setDraft] = useState(saved?.draft ?? '')
  /** Null until it is typed in: an answer keeps the subject it answers. */
  const [subject, setSubject] = useState<string | null>(saved?.subject ?? null)
  const [mode, setMode] = useState<'reply' | 'note'>(saved?.mode ?? 'reply')
  /** Set once the text is what the contact should read. */
  const [ready, setReady] = useState<Ready | null>(saved?.ready ?? null)
  const [aiWriting, setAiWriting] = useState(() => aiReady && localStorage.getItem(AI_WRITING) !== '0')
  const [writing, setWriting] = useState(false)
  const [explaining, setExplaining] = useState(false)
  const [sending, setSending] = useState(false)
  const [writeAnyway, setWriteAnyway] = useState(false)
  const [sent, setSent] = useState(0)

  const ai = useAi(conv.id, channel, `${messages.length} ${sent} ${conv.assigned_to}`)
  const request = useRef(saved?.request)
  const box = useRef<HTMLTextAreaElement>(null)
  const writtenAt = useRef(0)
  const asked = useRef('')
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  useEffect(() => {
    saveUnsent(key, draft.trim() ? { draft, subject, mode, ready, request: request.current } : null)
  }, [key, draft, subject, mode, ready])

  const lastSubject = [...messages].reverse().find((m) => m.email_subject)?.email_subject
  const subjectText = subject ?? replySubject(lastSubject)
  const win = sessionWindow(conv.last_inbound_at)
  const stopped = ai.state?.stopped ?? (!byEmail && conv.contacts?.opt_in_status === 'opted_out' ? 'stop' : null)
  const mayAsk = stopped === 'stop' || stopped === 'unsubscribe'
  const reply = mode === 'reply'

  /** Why nobody can be written to from here, in place of the box. Notes always work. */
  const wall: React.ReactNode = !reply ? null
    : stopped && !(mayAsk && writeAnyway) ? <Bar tone="red" action={mayAsk && <Button size="sm" onClick={() => setWriteAnyway(true)}>Write anyway</Button>}>{STOPPED[stopped]}</Bar>
    : byEmail && !emailReady ? <Bar>Email is not connected yet. <Link href="/leads?tab=setup" style={{ color: 'inherit', fontWeight: 600 }}>Set it up in B2B leads › Setup</Link></Bar>
    : byEmail && !conv.contacts?.email ? <Bar>No email address is saved for this contact.</Bar>
    : !byEmail && !conv.contacts?.phone ? <Bar>No phone number is saved for this contact.</Bar>
    : !byEmail && !win.open ? (
      <Bar action={<Button size="sm" variant="primary" onClick={onTemplates}>Pick a template</Button>}>
        {conv.last_inbound_at ? 'Their last message is more than 24 hours old.' : 'They have not written to you yet.'} WhatsApp only lets you send an approved template now.
      </Bar>
    ) : null

  /** The box still holds the team's own words; the first press lets the AI write them. */
  const toWrite = aiWriting && reply && !ready && !draft.startsWith('/')
  const stale = !!ready?.meaning && ready.text !== draft.trim()
  const check = ready?.check?.filter((n) => draft.includes(n)) ?? []
  const picking = reply && !wall && draft.startsWith('/')
  const picks = quickReplies.filter((c) => c.shortcut.toLowerCase().startsWith(draft.slice(1).toLowerCase()))

  /** Turns what was typed or said into the message. Sends nothing. */
  async function write(said: string) {
    if (!said.trim() || writing) return
    setWriting(true)
    try {
      const res = await post(`/api/conversations/${conv.id}/compose`, { text: said, channel, needs_subject: byEmail && !subjectText.trim() })
      const json: Written & { error?: string } = await res.json()
      if (!here.current) return
      if (!res.ok) throw new Error(json.error)
      setDraft(json.text)
      if (json.subject) setSubject(json.subject)
      setReady({ text: json.text.trim(), before: said, meaning: json.meaning, check: json.check })
      writtenAt.current = Date.now()
    } catch (e: any) {
      if (here.current) toast(e.message || 'AI writing did not work', 'red')
    } finally {
      setWriting(false)
    }
  }

  function heard(text: string) {
    const whole = [ready ? '' : draft.trim(), text].filter(Boolean).join(' ')
    setReady(null)
    setDraft(whole)
    if (aiWriting && reply) write(whole)
  }

  /** What the text in the box says, for somebody who does not read Spanish. */
  async function explain(text: string) {
    asked.current = text
    const put = (meaning: string) => asked.current === text && setReady((r) => r && { ...r, text, meaning })
    const known = meanings.get(text)
    if (known) return put(known)
    setExplaining(true)
    try {
      const res = await post(`/api/conversations/${conv.id}/explain`, { text })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      meanings.set(text, json.meaning)
      put(json.meaning)
    } catch (e: any) {
      if (here.current) toast(e.message || 'Could not explain it', 'red')
    } finally {
      if (asked.current === text) setExplaining(false)
    }
  }

  function use(text: string, draftId?: string) {
    setMode('reply')
    setReady({ text: text.trim(), before: ready?.before ?? draft, draftId })
    setDraft(text)
    if (aiReady) explain(text.trim())
  }

  function change(text: string) {
    setDraft(text)
    // An emptied box starts over.
    if (!text.trim()) setReady(null)
  }

  /** After a lost connection: did the message reach the server or not? */
  async function arrived(text: string, known: Set<string>): Promise<'yes' | 'no' | 'unknown'> {
    try {
      const res = await fetch(`/api/conversations/${conv.id}/messages?limit=10`, { cache: 'no-store' })
      if (!res.ok) return 'unknown'
      const { messages: latest } = (await res.json()) as { messages: Msg[] }
      return latest.some((m) => !known.has(m.id) && m.sender_type === 'agent' && m.content === text && m.status !== 'failed') ? 'yes' : 'no'
    } catch {
      return 'unknown'
    }
  }

  async function send() {
    const text = draft.trim()
    if (picking) return void (picks[0] && pick(picks[0]))
    if (!text || sending || writing || wall) return
    if (toWrite) return write(text)
    if (Date.now() - writtenAt.current < LOOK_FIRST_MS) return
    if (reply && byEmail && !subjectText.trim()) return toast('Write a subject first', 'red')

    const kind = !reply ? 'note' : byEmail ? 'email' : 'text'
    // With another subject it is a new email of the team, not the AI's answer.
    const draftId = reply && subject === null ? ready?.draftId : undefined
    const before = { draft: text, subject, mode, ready: ready ?? { text } }
    const known = new Set(messages.map((m) => m.id))
    const temporary = `tmp-${Date.now()}`
    const whole = `${subjectText} ${text}`
    if (request.current?.text !== whole) request.current = { text: whole, id: crypto.randomUUID() }

    setSending(true)
    if (kind === 'text') {
      setMessages((prev) => [...prev, {
        id: temporary, conversation_id: conv.id, sender_type: 'agent', sender_name: null, content_type: 'text', content: text,
        media_url: null, media_mime: null, media_filename: null, message_id: null, template_name: null, status: 'sending',
        error_message: null, is_internal_note: false, created_at: new Date().toISOString(),
      }])
    }
    setDraft('')
    setReady(null)

    /** Nobody should have to write a message twice. */
    const giveBack = (keep: Ready) => {
      setMessages((prev) => prev.filter((m) => m.id !== temporary))
      if (!here.current) {
        giveBackUnsent(key, { ...before, ready: keep, request: request.current })
        return onUnsent()
      }
      setDraft((now) => (now.trim() ? `${text}\n${now}` : text))
      setSubject(before.subject)
      setMode(before.mode)
      setReady(keep)
    }

    try {
      const res = draftId
        ? await post(`/api/ai/replies/${draftId}`, { action: 'send', body: text })
        : await post(`/api/conversations/${conv.id}/messages`, { kind, body: text, ...(kind === 'email' ? { subject: subjectText, request_id: request.current.id } : {}) })
      const json = await res.json()
      if (!res.ok) {
        // A draft can be sent once; what is in the box now is an ordinary message.
        giveBack({ ...before.ready, draftId: undefined })
        toast(json.error ?? 'Could not send', 'red')
        if (json.code === 'window_expired' && here.current) onTemplates()
      } else {
        setMessages((prev) => (json.message ? appendMessage(prev, json.message, temporary) : prev.filter((m) => m.id !== temporary)))
        if (here.current) setSubject(null)
        if (kind === 'email') toast('Email sent')
        onChanged()
      }
    } catch {
      const state = kind === 'text' && !draftId ? await arrived(text, known) : 'unknown'
      if (state === 'yes') onChanged()
      else {
        giveBack(before.ready)
        toast(state === 'no' ? 'Not sent: no connection. Your text is still in the box.' : 'No connection. Your text is still in the box. Look in the chat before you send it again.', 'red')
      }
    } finally {
      setSending(false)
      setSent((n) => n + 1)
    }
  }

  function pick(c: QuickReply) {
    setDraft(c.body)
    setReady({ text: c.body.trim() })
    box.current?.focus()
  }

  const chip = (on: boolean): React.CSSProperties => ({ background: on ? 'var(--w-btn)' : 'transparent', color: on ? '#fff' : 'var(--w-muted)' })

  return (
    <div className="relative px-3.5 pb-3 pt-2" style={{ background: 'var(--w-card)', borderTop: '1px solid var(--w-border)' }}>
      {picking && (
        <div className="absolute bottom-full left-3.5 right-3.5 z-10 mb-2 max-h-64 overflow-y-auto rounded-[10px] border p-1.5" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', boxShadow: '0 -4px 16px rgba(16,24,40,.12)' }}>
          <div className="px-2 pb-1 pt-1 text-[11.5px] font-bold" style={{ color: 'var(--w-muted)' }}>Quick replies</div>
          {picks.map((c) => (
            <button
              key={c.id}
              onClick={() => pick(c)}
              className="block min-h-9 w-full cursor-pointer rounded-lg border-0 bg-transparent px-2 py-1.5 text-left"
              style={{ color: 'var(--w-text)' }}
            >
              <b className="text-[12.5px]" style={{ color: 'var(--w-green-text)' }}>/{c.shortcut}</b>
              <span className="ml-2 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{c.body.length > 90 ? `${c.body.slice(0, 90)}…` : c.body}</span>
            </button>
          ))}
          {!picks.length && (
            <div className="px-2 pb-1.5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
              {quickReplies.length ? 'None starts with that.' : <>You have none yet. <Link href="/settings?s=quick" style={{ color: 'var(--w-green-text)' }}>Add them in Settings</Link></>}
            </div>
          )}
        </div>
      )}

      <AiNotices state={ai.state} usedDraft={ready?.draftId} onUse={use} onDiscard={ai.discard} />

      <div data-r="roomy" className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="flex rounded-full p-0.5" role="group" aria-label="What you are writing" style={{ background: 'var(--w-canvas)', border: '1px solid var(--w-border)' }}>
          {(['reply', 'note'] as const).map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)} className="cursor-pointer rounded-full border-0 px-2.5 py-[3px] text-[12px] font-semibold" style={chip(mode === m)}>
              {m === 'reply' ? 'Reply' : 'Note'}
            </button>
          ))}
        </span>
        {aiReady && reply && (
          <button
            role="switch"
            aria-checked={aiWriting}
            title="Write or speak in any language. The AI writes it in the customer's language, and you see it before it goes."
            onClick={() => {
              localStorage.setItem(AI_WRITING, aiWriting ? '0' : '1')
              setAiWriting(!aiWriting)
            }}
            className="flex cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 py-[3px] text-[12px] font-semibold"
            style={{ background: aiWriting ? 'var(--w-infotint)' : 'var(--w-canvas)', color: aiWriting ? 'var(--w-info-text)' : 'var(--w-muted)' }}
          >
            <IconSpark size={13} /> AI writing {aiWriting ? 'on' : 'off'}
          </button>
        )}
        <AiSwitch state={ai.state} channel={channel} onChange={(on) => ai.setActive(on).then(onChanged)} />
        {!wall && (
          <span data-r="hide" className="ml-auto text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
            {reply && byEmail ? 'Ctrl + Enter' : 'Enter'} {toWrite ? 'lets the AI write it, nothing is sent yet' : reply ? 'sends it' : 'saves it'}
          </span>
        )}
      </div>

      {!wall && reply && aiReady && ready?.before !== undefined && (
        <div className="mb-2 rounded-[10px] border px-3 py-2 text-[12.5px] leading-relaxed" style={{ background: stale ? 'var(--w-ambertint)' : 'var(--w-infotint)', borderColor: 'var(--w-border)' }}>
          <div className="flex items-center gap-3">
            <b className="flex-1" style={{ color: stale ? 'var(--w-amber-text)' : 'var(--w-info-text)' }}>
              {explaining ? 'Reading what it says…' : stale ? 'You changed the text. This meaning is old.' : ready.meaning ? 'What this message says' : 'Not explained yet'}
            </b>
            {!explaining && (stale || !ready.meaning) && (
              <LinkButton onClick={() => explain(draft.trim())}>{stale ? 'Explain again' : 'What does it say?'}</LinkButton>
            )}
            <LinkButton
              onClick={() => {
                asked.current = ''
                setExplaining(false)
                setDraft(ready.before!)
                setReady(null)
              }}
            >
              Undo
            </LinkButton>
          </div>
          {ready.meaning && !stale && !explaining && <div className="max-h-[4.9em] overflow-y-auto min-[901px]:max-h-40">{ready.meaning}</div>}
          {!!check.length && (
            <div className="mt-1 font-semibold" style={{ color: 'var(--w-amber-text)' }}>Check before sending: you did not say {check.join(', ')}</div>
          )}
        </div>
      )}

      {wall ?? (
        <>
          {byEmail && reply && (
            <input
              aria-label="Subject"
              placeholder="Subject"
              lang="es"
              value={subjectText}
              onChange={(e) => setSubject(e.target.value)}
              className="w-field mb-2 w-full rounded-xl border px-3 py-2 text-[13px] font-semibold outline-none"
              style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}
            />
          )}

          <div
            className="w-field flex items-end gap-1.5 rounded-xl border px-2 py-1.5"
            style={{ background: reply ? 'var(--w-canvas)' : 'var(--w-note)', borderColor: reply ? 'var(--w-border)' : 'var(--w-note-line)', color: reply ? 'var(--w-text)' : 'var(--w-note-text)' }}
          >
            {!byEmail && reply && (
              <button title="Templates" aria-label="Pick a template" onClick={onTemplates} className="w-icon-btn flex cursor-pointer items-center justify-center self-end border-0 bg-transparent p-1.5" style={{ color: 'var(--w-muted)' }}>
                <IconTemplates size={18} />
              </button>
            )}
            {reply && !draft && quickReplies.length > 0 && (
              <button title="Quick replies" aria-label="Quick replies" onClick={() => setDraft('/')} className="w-icon-btn flex cursor-pointer items-center justify-center self-end border-0 bg-transparent p-1.5 text-[16px] font-bold leading-none" style={{ color: 'var(--w-muted)' }}>
                /
              </button>
            )}
            {voiceReady && <MicButton key={key} onText={heard} onError={(t) => toast(t, 'red')} />}

            <textarea
              ref={box}
              aria-label={reply ? 'Message' : 'Internal note'}
              value={draft}
              readOnly={writing}
              // The team types in several languages here; the finished message is Spanish.
              spellCheck={!!ready}
              lang={ready ? 'es' : undefined}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                // An email has paragraphs, and a phone has no Shift key: there Enter is a new line.
                const plain = !(byEmail && reply) && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches
                if (!plain && !e.ctrlKey && !e.metaKey) return
                e.preventDefault()
                send()
              }}
              rows={byEmail && reply ? 2 : 1}
              placeholder={!reply ? 'Write a note. Only your team sees it.' : toWrite ? 'Write or say it in any language…' : byEmail ? 'Write your email…' : 'Type a message…'}
              className="field-sizing-content max-h-[30vh] min-h-[24px] min-w-0 flex-1 resize-none self-center border-0 bg-transparent px-1 py-1 text-[14px] outline-none"
            />

            <Button
              variant="primary"
              size="sm"
              onClick={send}
              loading={sending || writing}
              disabled={!draft.trim() || picking}
              aria-label={toWrite ? 'Write it with AI' : reply ? 'Send' : 'Save the note'}
              title={toWrite ? 'The AI writes it in the customer\'s language. Nothing is sent yet.' : reply ? 'Send' : 'Save the note'}
              style={{ borderRadius: 999, padding: '7px 11px', ...(toWrite ? { background: '#1D4ED8' } : {}) }}
            >
              {toWrite ? <IconSpark size={16} /> : <IconSend size={16} />}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function Bar({ tone = 'amber', action, children }: { tone?: 'amber' | 'red'; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] px-3 py-2.5 text-[12.5px] leading-snug"
      style={tone === 'red' ? { background: 'var(--w-errortint)', color: 'var(--w-error-text)' } : { background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
    >
      <span className="min-w-[60%] flex-1">{children}</span>
      {action}
    </div>
  )
}

function LinkButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-semibold" style={{ color: 'var(--w-info-text)' }}>
      {children}
    </button>
  )
}
