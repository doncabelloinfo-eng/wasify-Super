import type { Heard, SpeechToText, SpeechUsage } from './index'

/**
 * Deepgram, pre-recorded audio. Checked against developers.deepgram.com on
 * 26 December 2026:
 * - Ogg and Opus are on the list of supported formats, and the format need not
 *   be named, so WhatsApp's voice notes go in as they are.
 * - Spanish with other languages in between: language=multi plus a hint. A hint
 *   leans towards a language without shutting the others out.
 * - "multi" knows some 55 languages but not Punjabi or Urdu: it writes those
 *   down as something else, usually Hindi. Each has a model of its own, so a
 *   doubtful recording is heard again by both and the surest answer counts.
 * - By default Deepgram keeps recordings to improve its models. mip_opt_out
 *   stops that: kept only while the request is worked on. Together with the EU
 *   address the audio does not leave the EU.
 */

const LISTEN = 'https://api.eu.deepgram.com/v1/listen'
/** Accounts and billing exist only here. No audio goes to this address. */
const MANAGE = 'https://api.deepgram.com/v1/projects'

const key = () => process.env.DEEPGRAM_API_KEY?.trim() ?? ''
const model = () => process.env.DEEPGRAM_MODEL?.trim() || 'nova-3'

const failed = (reason: Exclude<Heard, { ok: true }>['reason'], error: string): Heard => ({ ok: false, reason, error })
const DOWN = 'The voice service is not answering. Try again in a moment.'

type Take = { heard: Heard; sure: number; languages: string[] }

async function listen(audio: Blob, mime: string, language: string, expect: string[] = []): Promise<Take> {
  const nothing = (heard: Heard): Take => ({ heard, sure: 0, languages: [] })
  const query = new URLSearchParams({ model: model(), language, smart_format: 'true', mip_opt_out: 'true' })
  for (const hint of expect) query.append('language_hint', hint)
  try {
    const res = await fetch(`${LISTEN}?${query}`, {
      method: 'POST', headers: { Authorization: `Token ${key()}`, 'Content-Type': mime }, body: audio, signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      console.error('[speech] Deepgram', language, res.status, (await res.text()).slice(0, 300))
      if (res.status === 401 || res.status === 403) return nothing(failed('key', 'Deepgram did not accept the key. Check DEEPGRAM_API_KEY in Vercel.'))
      if (res.status === 402) return nothing(failed('credit', 'The Deepgram credit is used up.'))
      if (res.status === 429) return nothing(failed('busy', 'Deepgram has too much to do at the moment. Try again in a minute.'))
      if (res.status === 400) return nothing(failed('audio', 'This recording could not be read'))
      return nothing(failed('down', DOWN))
    }
    const out: any = await res.json()
    const best = out?.results?.channels?.[0]?.alternatives?.[0]
    const text = String(best?.transcript ?? '').trim()
    const seconds = Number(out?.metadata?.duration)
    if (!text) return nothing(failed('silence', 'No words were heard'))
    return {
      heard: { ok: true, text, seconds: Number.isFinite(seconds) ? Math.round(seconds) : null },
      // An answer that does not say how sure it is counts as sure.
      sure: Number.isFinite(Number(best.confidence ?? NaN)) ? Number(best.confidence) : 1,
      languages: Array.isArray(best.languages) ? best.languages.map(String) : [],
    }
  } catch (e) {
    console.error('[speech] Deepgram not reached', language, e)
    return nothing(failed('down', DOWN))
  }
}

const NOT_IN_MULTI = ['pa', 'ur']
/** What Punjabi and Urdu are taken for. */
const MISTAKEN_FOR = ['hi', 'gu', 'bn', 'mr', 'ar', 'fa']
const DOUBTFUL = 0.7

async function transcribe(audio: Blob, { mime, expect }: { mime: string; expect: string[] }): Promise<Heard> {
  const first = await listen(audio, mime, 'multi', expect)
  const doubtful = first.heard.ok
    ? first.sure < DOUBTFUL || first.languages.some((l) => MISTAKEN_FOR.includes(l) && !expect.includes(l))
    : first.heard.reason === 'silence'
  if (!doubtful) return first.heard
  const others = await Promise.all(NOT_IN_MULTI.map((language) => listen(audio, mime, language)))
  return [first, ...others].reduce((best, take) => (take.heard.ok && take.sure > best.sure ? take : best)).heard
}

/** Credit needs a key with the Admin role; any key may see the minutes. */
async function usage(now = new Date()): Promise<SpeechUsage> {
  const ask = async (path: string) => {
    const res = await fetch(MANAGE + path, { headers: { Authorization: `Token ${key()}` }, cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw Object.assign(new Error(`Deepgram ${res.status}`), { status: res.status })
    return res.json() as Promise<any>
  }
  try {
    const project = (await ask('')).projects?.[0]?.project_id
    if (!project) return { ok: false, credit: null, minutes: null, error: 'The key belongs to no Deepgram project' }
    const today = now.toISOString().slice(0, 10)
    const [balances, used] = await Promise.allSettled([
      ask(`/${project}/balances`),
      ask(`/${project}/usage/breakdown?start=${today.slice(0, 8)}01&end=${today}`),
    ])
    const dollars = balances.status === 'fulfilled'
      ? (balances.value.balances ?? []).filter((b: any) => /usd/i.test(b.units ?? '')).map((b: any) => Number(b.amount)) : []
    const hours = used.status === 'fulfilled' ? (used.value.results ?? []).reduce((sum: number, r: any) => sum + (Number(r.hours) || 0), 0) : null
    return {
      ok: true,
      credit: dollars.length ? Math.round(dollars.reduce((a: number, b: number) => a + b, 0) * 100) / 100 : null,
      minutes: hours === null ? null : Math.round(hours * 60),
      error: null,
    }
  } catch (e: any) {
    console.error('[speech] Deepgram usage', e?.message ?? e)
    return {
      ok: false, credit: null, minutes: null,
      error: e?.status === 401 || e?.status === 403 ? 'Deepgram did not accept the key. Check DEEPGRAM_API_KEY in Vercel.' : 'Deepgram is not answering',
    }
  }
}

export const deepgram: SpeechToText = {
  name: 'Deepgram', keyName: 'DEEPGRAM_API_KEY', configured: () => !!key(), model, transcribe, usage,
}
