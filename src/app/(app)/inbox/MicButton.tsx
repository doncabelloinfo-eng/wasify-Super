'use client'

import { useEffect, useRef, useState } from 'react'
import { IconMic } from '@/components/icons'

const MAX_SECONDS = 180

/** Tap, speak, tap again: gives back what was said as text. */
export function MicButton({ onText, onError }: { onText: (text: string) => void; onError: (text: string) => void }) {
  const [state, setState] = useState<'idle' | 'recording' | 'reading'>('idle')
  const [seconds, setSeconds] = useState(0)
  const recorder = useRef<MediaRecorder | null>(null)
  const gone = useRef(false)

  useEffect(() => {
    gone.current = false
    return () => {
      // Another chat was opened: stop listening and forget the recording.
      gone.current = true
      if (recorder.current?.state === 'recording') recorder.current.stop()
    }
  }, [])

  useEffect(() => {
    if (state !== 'recording') return
    const t = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [state])
  useEffect(() => {
    if (seconds >= MAX_SECONDS) recorder.current?.stop()
  }, [seconds])

  async function start() {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      onError('The microphone is not allowed. Allow it for this site in Chrome.')
      return
    }
    if (gone.current) return stream.getTracks().forEach((t) => t.stop())
    const parts: Blob[] = []
    const rec = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 })
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data)
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop())
      if (gone.current) return
      setState('reading')
      try {
        const form = new FormData()
        form.set('audio', new Blob(parts, { type: rec.mimeType }))
        const res = await fetch('/api/voice', { method: 'POST', body: form })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error)
        if (!gone.current) onText(json.text)
      } catch (e: any) {
        if (!gone.current) onError(e.message || 'Could not read the recording')
      } finally {
        if (!gone.current) setState('idle')
      }
    }
    recorder.current = rec
    setSeconds(0)
    rec.start()
    setState('recording')
  }

  const on = state === 'recording'
  return (
    <button
      type="button"
      title={on ? 'Stop and write it down' : 'Say it'}
      aria-label={on ? 'Stop recording' : 'Record a message'}
      disabled={state === 'reading'}
      onClick={() => (on ? recorder.current?.stop() : start())}
      className="flex cursor-pointer items-center gap-1 rounded-full border-0 px-1.5 py-1 text-[12px] font-bold"
      style={{ background: on ? '#EF4444' : 'transparent', color: on ? '#fff' : 'var(--w-muted)' }}
    >
      <span className={state === 'reading' ? 'w-pulse' : ''}><IconMic size={18} /></span>
      {on && `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}
      {state === 'reading' && '…'}
    </button>
  )
}
