/**
 * Text somebody typed in a chat and has not sent. It stays on this device per
 * chat and channel, so changing chats, a lost connection or closing the app
 * never costs anybody their words.
 */

const KEY = 'wasify-unsent'
const KEEP_DAYS = 7
const KEEP_CHATS = 30

/** Text that goes out as it is, and what is known about it. */
export type Ready = {
  /** The words `meaning` and `check` belong to. */
  text: string
  /** What stood in the box before, so it can be put back. */
  before?: string
  meaning?: string
  check?: string[]
  /** The AI draft it came from. Sending it keeps the AI on in the chat. */
  draftId?: string
}

export type Unsent = {
  draft: string
  subject: string | null
  mode: 'reply' | 'note'
  ready: Ready | null
  /** The id one email was tried with: the same id again cannot send it twice. */
  request?: { text: string; id: string }
}

const read = (): Record<string, Unsent & { at: number }> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

export const unsentKey = (conversationId: string, channel: string) => `${conversationId} ${channel}`

export const loadUnsent = (key: string): Unsent | null => read()[key] ?? null

export function saveUnsent(key: string, value: Unsent | null) {
  const all = read()
  if (!value && !(key in all)) return
  delete all[key]
  if (value) all[key] = { ...value, at: Date.now() }
  const kept = Object.entries(all)
    .filter(([, v]) => Date.now() - v.at < KEEP_DAYS * 86400_000)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, KEEP_CHATS)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch {
    /* storage full or off: the text is still on screen */
  }
}

/** Puts words back in a chat that is not on screen, in front of anything typed since. */
export function giveBackUnsent(key: string, value: Unsent) {
  const now = loadUnsent(key)
  saveUnsent(key, now?.draft.trim() ? { ...now, draft: `${value.draft}\n${now.draft}`, ready: null } : value)
}

/** What waits in each chat of one inbox, for the list. */
export function unsentTexts(channel: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(read()).filter(([k]) => k.endsWith(` ${channel}`)).map(([k, v]) => [k.split(' ')[0], v.draft])
  )
}

export const clearUnsent = () => localStorage.removeItem(KEY)
