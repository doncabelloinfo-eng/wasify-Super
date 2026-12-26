/** Working time in the shop's own time zone. */

export type DayHours = { day: number; open?: string; close?: string; closed?: boolean }

const DEFAULT_HOURS: DayHours[] = [1, 2, 3, 4, 5].map((day) => ({ day, open: '09:00', close: '18:00' }))
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function localParts(at: Date, tz: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { day: WEEKDAYS.indexOf(get('weekday')), minutes: Number(get('hour')) * 60 + Number(get('minute')) }
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + (m || 0)
}

export function isWorkingTime(at: Date, hours: DayHours[] | null | undefined, tz = 'Europe/Madrid'): boolean {
  const list = hours?.length ? hours : DEFAULT_HOURS
  const { day, minutes } = localParts(at, tz)
  const today = list.find((h) => Number(h.day) === day)
  if (!today || today.closed) return false
  return minutes >= toMinutes(today.open ?? '09:00') && minutes < toMinutes(today.close ?? '18:00')
}

/** Working minutes between two moments, to a five-minute step. */
export function workingMinutes(from: Date, to: Date, hours: DayHours[] | null | undefined, tz = 'Europe/Madrid'): number {
  const STEP = 5 * 60_000
  let total = 0
  // Ten days is far beyond any alert we time, and bounds the loop.
  const end = Math.min(to.getTime(), from.getTime() + 10 * 86_400_000)
  for (let t = from.getTime(); t + STEP <= end; t += STEP) {
    if (isWorkingTime(new Date(t), hours, tz)) total += 5
  }
  return total
}

/** Follow-ups go out between 09:00 and 20:00. Null = fine right now. */
export function nextFollowupSlot(at: Date, tz = 'Europe/Madrid'): Date | null {
  const { minutes } = localParts(at, tz)
  if (minutes >= 9 * 60 && minutes < 20 * 60) return null
  const wait = minutes < 9 * 60 ? 9 * 60 - minutes : 24 * 60 - minutes + 9 * 60
  return new Date(at.getTime() + wait * 60_000)
}
