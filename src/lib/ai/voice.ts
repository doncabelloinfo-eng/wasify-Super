import { mediaPath, MEDIA_BUCKET } from '@/lib/whatsapp/media-ref'
import { agentConfigured } from './agent'
import { explainVoice } from './assist'

/**
 * Speech to text. Claude does not take audio, so Whisper (hosted by Groq)
 * writes the words down and Claude says what they mean.
 *
 * Used for voice notes from contacts and for what a team member dictates.
 */

export type VoiceNote = { text?: string; meaning?: string; error?: string }

const ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions'
const MODEL = 'whisper-large-v3'
/** Limit of the free plan. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024

export const voiceConfigured = () => !!process.env.GROQ_API_KEY?.trim()

/** Groq goes by the file name's ending. */
const ENDING: Record<string, string> = {
  'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'audio/webm': 'webm', 'video/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/aac': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac',
}
export const audioEnding = (mime: string | null | undefined): string | null => ENDING[(mime ?? '').split(';')[0].trim().toLowerCase()] ?? null

type Segment = { text?: string; no_speech_prob?: number; avg_logprob?: number }

/** Whisper invents a sentence for silence; these are its own signs of that. */
export function wordsOf(out: { text?: string; segments?: Segment[] }): string {
  if (!out.segments?.length) return (out.text ?? '').trim()
  return out.segments.filter((s) => !((s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -1)).map((s) => s.text ?? '').join('').trim()
}

export async function transcribe(audio: Blob, mime: string | null | undefined): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const ending = audioEnding(mime)
  if (!ending) return { ok: false, error: 'This kind of audio file cannot be read' }
  if (!audio.size) return { ok: false, error: 'The recording is empty' }
  if (audio.size > MAX_AUDIO_BYTES) return { ok: false, error: 'The recording is too long' }

  const form = new FormData()
  form.set('file', new File([audio], `voice.${ending}`))
  form.set('model', MODEL)
  form.set('response_format', 'verbose_json')
  form.set('temperature', '0')
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY!.trim()}` }, body: form, signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      console.error('[voice] Groq', res.status, (await res.text()).slice(0, 300))
      return {
        ok: false,
        error: res.status === 401 ? 'Groq did not accept the key. Check GROQ_API_KEY in Vercel.'
          : res.status === 429 ? 'The Groq limit is used up for now. Try again later.'
          : 'The voice service is not answering. Try again in a moment.',
      }
    }
    const text = wordsOf(await res.json())
    return text ? { ok: true, text } : { ok: false, error: 'No words were heard' }
  } catch (e) {
    console.error('[voice] Groq not reached', e)
    return { ok: false, error: 'The voice service is not answering. Try again in a moment.' }
  }
}

/** A saved voice note as text. Null = not set up, so there is nothing to say about it. */
export async function hearStored(db: any, mediaRef: string, mime: string | null): Promise<VoiceNote | null> {
  if (!voiceConfigured()) return null
  const path = mediaPath(mediaRef)
  const { data } = path ? await db.storage.from(MEDIA_BUCKET).download(path) : { data: null }
  if (!data) return { error: 'The voice message could not be opened' }
  const heard = await transcribe(data, mime)
  return heard.ok ? { text: heard.text } : { error: heard.error }
}

/** Adds what it means. The words stay even when Claude is not available. */
export async function addMeaning(db: any, messageId: string, voice: VoiceNote): Promise<VoiceNote> {
  if (!voice.text || !agentConfigured()) return voice
  try {
    const full = { text: voice.text, meaning: await explainVoice(voice.text) }
    const { error } = await db.from('messages').update({ voice: full }).eq('id', messageId)
    if (error) console.error('[voice] meaning not saved', error.message)
    return full
  } catch (e) {
    console.error('[voice] no meaning', e)
    return voice
  }
}
