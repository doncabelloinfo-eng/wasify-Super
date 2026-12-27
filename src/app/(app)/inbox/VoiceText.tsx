'use client'

import { useState } from 'react'
import type { VoiceNote } from '@/lib/ai/voice'

/** A voice message: the player with its Transcript button, then what the person asks and their own words. */
export function VoiceText({ messageId, src, voice, recorded, canExplain, onRead }: {
  messageId: string
  src: string | null
  voice: VoiceNote | null | undefined
  /** The recording is still there. */
  recorded: boolean
  canExplain: boolean
  onRead: (patch: { voice: VoiceNote; media_url: string | null }) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function read() {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`/api/messages/${messageId}/voice`, { method: 'POST' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      onRead({ voice: json.voice, media_url: json.media_url })
    } catch (e: any) {
      setError(e.message || 'Could not read it')
    } finally {
      setBusy(false)
    }
  }

  const problem = error || (!voice?.text && voice?.error) || ''
  return (
    <>
      {(src || (recorded && !voice?.text)) && (
        <div className="mb-1 flex flex-wrap items-center gap-1.5">
          {src && <audio controls preload="none" src={src} className="h-10 w-[min(280px,62vw)] min-w-[170px] flex-1" />}
          {!voice?.text && (
            <button
              onClick={read} disabled={busy} title="Writes down what they say. The recording is deleted afterwards"
              className="h-9 shrink-0 cursor-pointer rounded-full border px-3 text-[12.5px] font-semibold disabled:cursor-default"
              style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', color: 'var(--w-info-text)' }}
            >
              {busy ? 'Listening…' : 'Transcript'}
            </button>
          )}
        </div>
      )}
      {(voice?.text || problem) && (
        <div className="mb-1 rounded-md px-2 py-1.5 text-[12.5px] leading-snug" style={{ background: 'rgba(37,99,235,.09)' }}>
          {voice?.meaning && <div><b>What they say:</b> {voice.meaning}</div>}
          {voice?.text && (
            <div className={voice.meaning ? 'mt-1' : ''} style={{ opacity: voice.meaning ? 0.75 : 1 }}>“{voice.text}”</div>
          )}
          {voice?.long && <div className="mt-1 font-semibold">Long voice note: listen to it yourself.</div>}
          {voice?.text && !recorded && <div className="mt-1 text-[11.5px]" style={{ opacity: 0.75 }}>Written down automatically. The recording was deleted.</div>}
          {problem && <div role="alert" style={{ color: 'var(--w-error-text)' }}>{problem}</div>}
          {canExplain && voice?.text && !voice.meaning && (
            <button onClick={read} disabled={busy} className="mt-0.5 cursor-pointer border-0 bg-transparent p-0 text-[12px] font-semibold" style={{ color: 'var(--w-info-text)' }}>
              {busy ? 'Reading…' : 'Explain it'}
            </button>
          )}
        </div>
      )}
    </>
  )
}
