import { notify } from '@/lib/contacts'
import { getB2bConfig } from '@/lib/b2b/config'
import { speech, type Heard } from '@/lib/speech'
import { mediaPath, MEDIA_BUCKET } from '@/lib/whatsapp/media-ref'
import { agentConfigured } from './agent'
import { explainVoice } from './assist'

/**
 * Voice notes from contacts, and what a team member dictates. Claude does not
 * take audio, so a speech service writes the words down and Claude says what
 * they mean.
 *
 * A recording is deleted once it is text. It stays only while a person still
 * has to listen: it could not be read, or it is a long one.
 */

export type VoiceNote = { text?: string; meaning?: string; error?: string; seconds?: number; long?: boolean }

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024
/** Longer than this goes to a person, with the text to read along. */
export const LONG_SECONDS = 120

export const voiceConfigured = () => speech.configured()
export const voiceKeyMissing = () => `Add ${speech.keyName} in Vercel first.`

const baseMime = (mime: string | null | undefined) => (mime ?? '').split(';')[0].trim().toLowerCase()
/** Browsers call a sound-only WebM recording a video. */
export const isAudio = (mime: string | null | undefined) => /^audio\/|^video\/webm$/.test(baseMime(mime))

/** Spanish first for customers. The team dictates in Hindi, Urdu, English or Spanish. */
const EXPECT = { customer: ['es'], team: ['hi', 'en', 'es'] }

export async function transcribe(audio: Blob, mime: string | null | undefined, from: keyof typeof EXPECT): Promise<Heard> {
  if (!isAudio(mime)) return { ok: false, reason: 'audio', error: 'This kind of audio file cannot be read' }
  if (!audio.size) return { ok: false, reason: 'audio', error: 'The recording is empty' }
  if (audio.size > MAX_AUDIO_BYTES) return { ok: false, reason: 'audio', error: 'The recording is too long' }
  return speech.transcribe(audio, { mime: baseMime(mime), expect: EXPECT[from] })
}

/** A saved voice note as text, or why there is none. Never nothing: silence would hide it. */
export async function hearStored(db: any, userId: string, mediaRef: string | null, mime: string | null): Promise<VoiceNote> {
  if (!voiceConfigured()) return { error: `Voice notes are not set up yet: ${speech.keyName} is missing in Vercel` }
  const path = mediaPath(mediaRef)
  const { data } = path ? await db.storage.from(MEDIA_BUCKET).download(path) : { data: null }
  if (!data) return { error: 'The voice message could not be opened' }
  const heard = await transcribe(data, mime, 'customer')
  if (!heard.ok) {
    if (heard.reason === 'credit') await creditGone(db, userId)
    return { error: heard.error }
  }
  await creditBack(db, userId)
  const { text, seconds } = heard
  return { text, ...(seconds ? { seconds } : {}), ...(seconds && seconds > LONG_SECONDS ? { long: true } : {}) }
}

/** Why there are no words, ready to stand in the middle of a sentence. */
export const whyUnread = (voice: VoiceNote | null | undefined) => (voice?.error ?? 'The recording did not arrive').replace(/\.$/, '')

/** Nobody but a person can deal with this one. */
export const forPerson = (voice: VoiceNote | null | undefined) => !voice?.text || !!voice.long

/** Adds what it means. The words stay even when Claude is not available. */
export async function addMeaning(db: any, userId: string, messageId: string, voice: VoiceNote): Promise<VoiceNote> {
  if (!voice.text || !agentConfigured()) return voice
  try {
    const full = { ...voice, meaning: await explainVoice(userId, voice.text) }
    const { error } = await db.from('messages').update({ voice: full }).eq('id', messageId)
    if (error) console.error('[voice] meaning not saved', error.message)
    return full
  } catch (e) {
    console.error('[voice] no meaning', e)
    return voice
  }
}

/**
 * The words are saved, so the recording goes. Returns whether it is gone.
 * The file first: a row that points nowhere is a smaller fault than a
 * recording nobody knows about.
 */
export async function dropRecording(db: any, messageId: string, mediaRef: string | null): Promise<boolean> {
  const path = mediaPath(mediaRef)
  if (!path) return false
  const { error } = await db.storage.from(MEDIA_BUCKET).remove([path])
  if (error) {
    console.error('[voice] recording not deleted', messageId, error.message)
    return false
  }
  await db.from('messages').update({ media_url: null, media_size: null }).eq('id', messageId)
  return true
}

/* ------------------------------------------------------------------ */
/* What is left to spend                                               */
/* ------------------------------------------------------------------ */

/** About 1,900 minutes at the price of December 2026. */
export const LOW_CREDIT = 10
const LOOK_AGAIN_MS = 6 * 3_600_000

export type VoiceReport = { at: string; credit: number | null; minutes: number | null; error: string | null }

/** 0 fine or not known, 1 little left, 2 used up. */
export const creditLevel = (credit: number | null) => (credit === null ? 0 : credit <= 0 ? 2 : credit < LOW_CREDIT ? 1 : 0)

/** Looks at most every few hours, unless somebody asks. Alerts once per level, not each time. */
export async function checkCredit(db: any, userId: string, force = false): Promise<VoiceReport | null> {
  if (!voiceConfigured()) return null
  const { voice_report: last, voice_level: before = 0 } = await getB2bConfig(db, userId)
  if (!force && last && Date.now() - new Date(last.at).getTime() < LOOK_AGAIN_MS) return last

  const { ok, credit, minutes, error } = await speech.usage()
  const report: VoiceReport = { at: new Date().toISOString(), credit, minutes, error }
  // Not known is not "topped up": the level stays until a real figure says so.
  const level = ok && credit !== null ? creditLevel(credit) : before
  await db.from('b2b_config').upsert({ user_id: userId, voice_report: report, voice_level: level }, { onConflict: 'user_id' })
  if (level > before) {
    await notify(db, userId, level === 2 ? 'error' : 'warning', level === 2
      ? `The ${speech.name} credit is used up. Voice notes come to you until you top it up.`
      : `Only $${credit!.toFixed(2)} of ${speech.name} credit is left for voice notes. Top it up soon.`, '/chatbot')
  }
  return report
}

/** The service itself said so, which no balance check can make more certain. */
async function creditGone(db: any, userId: string) {
  const { voice_level: before = 0 } = await getB2bConfig(db, userId)
  if (before >= 2) return
  await db.from('b2b_config').upsert({ user_id: userId, voice_level: 2 }, { onConflict: 'user_id' })
  await notify(db, userId, 'error', `The ${speech.name} credit is used up. Voice notes come to you until you top it up.`, '/chatbot')
}

/** A key that may not see the credit never reports a top-up. A note that was read again does. */
async function creditBack(db: any, userId: string) {
  const { voice_level: level = 0, voice_report: last } = await getB2bConfig(db, userId)
  if (level === 2 && (last?.credit ?? null) === null) await db.from('b2b_config').upsert({ user_id: userId, voice_level: 0 }, { onConflict: 'user_id' })
}

/** One second of silence: enough to see that key, address and model work together. */
export async function testVoice(): Promise<{ ok: boolean; error: string | null }> {
  const samples = 16_000
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(samples, 24); wav.writeUInt32LE(samples * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  const heard = await transcribe(new Blob([wav]), 'audio/wav', 'customer')
  return heard.ok || heard.reason === 'silence' ? { ok: true, error: null } : { ok: false, error: heard.error }
}
