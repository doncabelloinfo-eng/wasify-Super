import { deepgram } from './deepgram'

/**
 * Speech to text, behind one small door.
 *
 * Nothing else in the app knows which service does the listening. To change
 * it: write another SpeechToText next to deepgram.ts and name it at the bottom.
 */

export type Heard =
  | { ok: true; text: string; seconds: number | null }
  | { ok: false; reason: 'key' | 'credit' | 'busy' | 'audio' | 'silence' | 'down'; error: string }

/** What is left to spend, and what was used this month. Null = the service does not tell. */
export type SpeechUsage = { ok: boolean; credit: number | null; minutes: number | null; error: string | null }

export interface SpeechToText {
  name: string
  /** The variable that holds the key, for "add it in Vercel" messages. */
  keyName: string
  configured(): boolean
  model(): string
  /** `expect`: the languages to expect first. Others are still understood. */
  transcribe(audio: Blob, options: { mime: string; expect: string[] }): Promise<Heard>
  usage(now?: Date): Promise<SpeechUsage>
}

export const speech: SpeechToText = deepgram
