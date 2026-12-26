'use client'

import { useState } from 'react'
import type { VoiceNote } from '@/lib/ai/voice'

/** Under a voice message: what the person asks, and their own words. */
export function VoiceText({ messageId, voice, canRead, onRead }: {
  messageId: string
  voice: VoiceNote | null | undefined
  /** A speech service is connected. */
  canRead: boolean
  onRead: (voice: VoiceNote) => void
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
      onRead(json.voice)
    } catch (e: any) {
      setError(e.message || 'Could not read it')
    } finally {
      setBusy(false)
    }
  }

  const problem = error || (!voice?.text && voice?.error) || ''
  if (!voice?.text && !canRead) return null
  return (
    <div className="mb-1 rounded-md px-2 py-1.5 text-[12.5px] leading-snug" style={{ background: 'rgba(37,99,235,.09)' }}>
      {voice?.meaning && <div><b>What they say:</b> {voice.meaning}</div>}
      {voice?.text && (
        <div className={voice.meaning ? 'mt-1' : ''} style={{ opacity: voice.meaning ? 0.75 : 1 }}>“{voice.text}”</div>
      )}
      {problem && <div style={{ color: 'var(--w-error-text)' }}>{problem}</div>}
      {canRead && !voice?.meaning && (
        <button onClick={read} disabled={busy} className="mt-0.5 cursor-pointer border-0 bg-transparent p-0 text-[12px] font-semibold" style={{ color: 'var(--w-info-text)' }}>
          {busy ? 'Listening…' : voice?.text ? 'Explain it' : 'What does it say?'}
        </button>
      )}
    </div>
  )
}
