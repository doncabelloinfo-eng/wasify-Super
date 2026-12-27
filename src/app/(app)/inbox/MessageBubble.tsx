'use client'

import { mediaSrc } from '@/lib/whatsapp/media-ref'
import { previewText } from '@/lib/preview'
import { kindLabel, templateTitle } from '@/lib/b2b/facts'
import type { VoiceNote } from '@/lib/ai/voice'
import { IconPaperclip } from '@/components/icons'
import { VoiceText } from './VoiceText'
import type { Msg } from './types'

export function needsDivider(prev: Msg | undefined, current: Msg) {
  if (!prev) return true
  return new Date(prev.created_at).toDateString() !== new Date(current.created_at).toDateString()
}

function dayLabel(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date(today.getTime() - 86400_000)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}

const TICKS: Record<string, [string, string]> = {
  sending: ['🕐', 'Sending'], sent: ['✓', 'Sent'], delivered: ['✓✓', 'Delivered'], read: ['✓✓', 'Read'], failed: ['✕', 'Not delivered'],
}

function Ticks({ status }: { status: string }) {
  const [mark, label] = TICKS[status] ?? []
  if (!mark) return null
  return (
    <span title={label} role="img" aria-label={label} style={status === 'read' ? { color: 'var(--w-info-text)' } : status === 'failed' ? { color: 'var(--w-error-text)' } : undefined}>
      {mark}
    </span>
  )
}

const MAIL_STATUS: Record<string, string> = { sending: 'Sending…', sent: 'Sent', delivered: 'Delivered', read: 'Opened', failed: 'Not delivered' }

/** Who wrote it, when it was not a person from the team. */
function sourceOf(m: Msg): string | null {
  if (m.sender_type === 'customer') return m.email_meta?.auto ? 'Automatic reply' : null
  if (m.automation === 'ai') return 'AI agent'
  if (m.automation) return `Automatic · ${kindLabel(m.automation)}`
  return m.sender_type === 'bot' ? 'Automatic' : null
}

export function MessageBubble({ message: m, showDivider, voiceReady, onVoice }: {
  message: Msg
  showDivider: boolean
  voiceReady: boolean
  onVoice: (patch: { voice: VoiceNote; media_url: string | null }) => void
}) {
  const outbound = m.sender_type !== 'customer'
  const mail = m.channel === 'email'
  const source = sourceOf(m)
  const time = new Date(m.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

  return (
    <>
      {showDivider && (
        <div className="my-2 flex justify-center">
          <span
            className="rounded-full px-2.5 py-[3px] text-[11px] font-semibold"
            style={{ background: 'var(--w-card)', color: 'var(--w-muted)' }}
          >
            {dayLabel(m.created_at)}
          </span>
        </div>
      )}

      {m.is_internal_note ? (
        <div className="flex justify-center">
          <div
            className="max-w-[75%] rounded-[10px] border px-3 py-2 text-[12.5px]"
            style={{ background: 'var(--w-note)', borderColor: 'var(--w-note-line)', color: 'var(--w-note-text)' }}
          >
            <div className="mb-0.5 text-[11px] font-bold">
              📝 Internal note · {m.sender_name || 'You'}:
            </div>
            {m.content}
          </div>
        </div>
      ) : (
        <div className={`flex ${outbound ? 'justify-end' : 'justify-start'}`}>
          <div
            className={outbound ? 'wbubout' : 'wbubin'}
            style={{
              maxWidth: mail ? '86%' : '72%',
              background: outbound ? 'var(--w-bubble-out)' : 'var(--w-bubble-in)',
              color: 'var(--w-bubble-text)',
              borderRadius: 10,
              padding: '7px 10px 5px',
              boxShadow: '0 1px 1px rgba(0,0,0,.08)',
            }}
          >
            {(m.content_type === 'image' || m.content_type === 'template') && m.media_url && (
              // Templates with an image header carry their image here — the
              // thread must show what the customer actually received.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={mediaSrc(m) ?? undefined}
                alt={m.media_filename || 'Photo'}
                className="mb-1 max-h-64 rounded-md"
                style={{ maxWidth: '100%' }}
              />
            )}

            {m.content_type === 'audio' && (outbound ? (
              mediaSrc(m) && <audio controls preload="none" src={mediaSrc(m)!} className="mb-1 h-10 w-[min(280px,62vw)]" />
            ) : (m.media_url || m.voice) && (
              <VoiceText messageId={m.id} src={mediaSrc(m)} voice={m.voice} recorded={!!m.media_url} canExplain={voiceReady} onRead={onVoice} />
            ))}

            {(m.content_type === 'document' || m.content_type === 'video' || (m.content_type === 'audio' && !m.media_url && !m.voice?.text)) && (
              <div
                className="mb-1 flex items-center gap-2 rounded-md px-2 py-1.5"
                style={{ background: 'rgba(0,0,0,.05)' }}
              >
                <IconPaperclip size={15} />
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px] font-semibold">
                    {m.media_filename || previewText(`[${m.content_type}]`)}
                  </span>
                  <span className="block text-[11.5px]" style={{ color: 'var(--w-bubble-soft)' }}>{m.media_mime || ''}</span>
                </span>
                {mediaSrc(m) && (
                  <a
                    href={mediaSrc(m)!}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto text-[12px] font-semibold underline"
                  >
                    Open
                  </a>
                )}
              </div>
            )}

            {(source || m.template_name) && (
              <div className="mb-1 text-[11.5px] font-semibold" style={{ color: 'var(--w-bubble-soft)' }}>
                {/* An automatic message already says which one it is. */}
                {[source, m.template_name && !(m.automation && m.automation !== 'ai') && `Template: ${templateTitle(m.template_name)}`].filter(Boolean).join(' · ')}
              </div>
            )}

            {mail && m.email_subject && m.content_type === 'text' && (
              <div className="mb-1 break-words text-[13.5px] font-bold leading-snug">{m.email_subject}</div>
            )}

            <div className={`whitespace-pre-wrap break-words text-[13.5px] ${mail ? 'leading-relaxed' : 'leading-snug'}`}>{previewText(m.content)}</div>

            {m.email_meta?.full && (
              <details className="mt-1.5 text-[12px]">
                <summary className="cursor-pointer" style={{ color: 'var(--w-bubble-soft)' }}>Show the whole email</summary>
                <div className="mt-1 whitespace-pre-wrap break-words">{m.email_meta.full}</div>
              </details>
            )}

            <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px]" style={{ color: 'var(--w-bubble-soft)' }}>
              {time}
              {outbound && (mail ? <span>· {MAIL_STATUS[m.status] ?? m.status}</span> : <Ticks status={m.status} />)}
            </div>

            {(m.status === 'failed' || !outbound || mail) && m.error_message && (
              <div className="mt-1 text-[11px]" style={{ color: 'var(--w-error-text)' }}>
                {m.error_message}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
