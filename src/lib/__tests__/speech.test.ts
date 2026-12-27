import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkReply } from '@/lib/ai/guard'
import { factsIn, openFacts, unconfirmed } from '@/lib/ai/spoken'
import { runTool, type ToolState } from '@/lib/ai/tools'
import { speech } from '@/lib/speech'

let n = 0
const at = () => new Date(Date.UTC(2026, 11, 26, 9, n, 0)).toISOString()
const base = (sender_type: string, more: object) => ({ id: String(++n), sender_type, content_type: 'text', content: '', created_at: at(), ...more }) as any
const wrote = (content: string) => base('customer', { content })
const spoke = (text: string) => base('customer', { content_type: 'audio', voice: { text } })
const we = (content: string) => base('bot', { content })

describe('what was only said out loud', () => {
  it('finds prices, quantities, addresses and tax numbers', () => {
    expect(factsIn('Me dijeron 12 euros')).toEqual(['12 euros'])
    expect(factsIn('Quiero 24 unidades de la cera y dos cajas del gel')).toEqual(['24 unidades', 'dos cajas'])
    expect(factsIn('Estoy en la calle Mayor número 12, 46001 Valencia').join('|')).toContain('46001')
    expect(factsIn('Mi NIF es 12345678Z')).toEqual(['12345678z'])
  })
  it('leaves ordinary talk alone', () => {
    for (const t of ['Hola, tengo una peluquería y quiero el kit', 'Llevo 5 años abierta', 'Llámame a las 17:30', 'Mi teléfono es 612345678']) expect(factsIn(t)).toEqual([])
  })
  it('is not certain until we repeated it and they answered', () => {
    const chat = [spoke('Mándalo a la calle Mayor 12')]
    expect(unconfirmed('Calle Mayor 12', chat)).toBe(true)
    chat.push(we('¿Es Calle Mayor 12?'))
    expect(unconfirmed('Calle Mayor 12', chat)).toBe(true)
    chat.push(wrote('sí'))
    expect(unconfirmed('Calle Mayor 12', chat)).toBe(false)
    expect(unconfirmed('Calle Mayor 21', chat)).toBe(true)
  })
  it('knows a quick yes that Meta dates before our question', () => {
    const chat = [spoke('calle Mayor 12'), we('¿Calle Mayor 12?'), wrote('sí')]
    chat[0].created_at = '2026-12-26T10:00:00.000Z'; chat[1].created_at = '2026-12-26T10:00:09.700Z'; chat[2].created_at = '2026-12-26T10:00:09.000Z'
    expect(unconfirmed('Calle Mayor 12', [chat[0], chat[2], chat[1]])).toBe(false)
  })
  it('counts a correction in writing', () => {
    const chat = [spoke('calle Mayor 12'), we('¿Calle Mayor 12, es correcto?'), wrote('no, es el 21')]
    expect(unconfirmed('Calle Mayor 21', chat)).toBe(false)
  })
  it('does not doubt what was written, or a chat without voice notes', () => {
    expect(unconfirmed('Calle Mayor 12', [wrote('Calle Mayor 12'), spoke('ya te lo he escrito')])).toBe(false)
    expect(unconfirmed('Calle Mayor 12', [wrote('hola')])).toBe(false)
    expect(unconfirmed('B12345678', [wrote('Mi CIF: B-1234.5678'), spoke('gracias')])).toBe(false)
    expect(unconfirmed('46001', [spoke('soy del 46001')], ['46001'])).toBe(false)
  })
  it('is saved only after the yes', async () => {
    const saved: any[] = []
    const chain: any = new Proxy({}, { get: (_t, k) => k === 'then' ? undefined : (v: any) => { if (k === 'update') saved.push(v); return k === 'eq' && saved.length ? Object.assign(Promise.resolve({ error: null }), chain2) : chain } })
    const chain2: any = { eq: () => Promise.resolve({ error: null }) }
    const heard = spoke('Mi NIF es B12345678')
    const state = { db: { from: () => chain }, userId: 'u', contact: { id: 'c' }, lead: { id: 'l' }, conversationId: 'k', mediaRefs: [], amounts: [], handoff: null, optedOut: false, used: [], messages: [heard] } as unknown as ToolState
    const first: any = await runTool(state, 'update_contact', { tax_id: 'B12345678' })
    expect(first.rejected[0]).toContain('nota de voz')
    expect(saved).toEqual([])
    state.messages = [heard, we('¿Tu NIF es B12345678?'), wrote('Sí')]
    const second: any = await runTool(state, 'update_contact', { tax_id: 'B12345678' })
    expect(second.saved).toEqual(['tax_id'])
    expect(saved).toEqual([{ tax_id: 'B12345678' }])
  })
})

describe('the answer to a voice note', () => {
  const chat = [spoke('Me dijeron que son 12 euros, quiero 24 unidades')]
  const check = (text: string, spoken = openFacts(chat, chat)) => checkReply({ text, segment: 'SAL', toolAmounts: [], introduced: true, spoken })
  it('has to check the figures', () => {
    expect(check('Perfecto, te lo preparo.').join()).toContain('24 unidades')
    expect(check('Para no equivocarme: ¿son 24 unidades, a 12 € cada una?')).toEqual([])
    expect(check('Just to be sure: 24 units?')).toEqual([])
  })
  it('may repeat a price they said only as a question', () => {
    expect(check('Son 12 € cada una. ¿Me confirmas que quieres 24 unidades?').join()).toContain('12 €')
    expect(check('¿Me confirmas que son 9 € y 24 unidades?').join()).toContain('9 €')
  })
  it('is free once they confirmed', () => {
    const later = [...chat, we('¿24 unidades y 12 euros?'), spoke('sí, 24 unidades')]
    expect(openFacts(later, later.slice(-1))).toEqual([])
  })
})

describe('Deepgram', () => {
  const answer = (body: unknown, status = 200) => vi.fn(async (..._a: any[]) => new Response(JSON.stringify(body), { status }))
  beforeEach(() => { vi.stubEnv('DEEPGRAM_API_KEY', 'k'); vi.stubEnv('DEEPGRAM_MODEL', ''); vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const audio = new Blob([new Uint8Array(10)])
  const listen = () => speech.transcribe(audio, { mime: 'audio/ogg', expect: ['es'] })

  it('asks in the EU, for Spanish with others in between, and lets nothing be kept', async () => {
    const f = answer({ metadata: { duration: 12.6 }, results: { channels: [{ alternatives: [{ transcript: ' Hola, quiero 24. ' }] }] } })
    vi.stubGlobal('fetch', f)
    expect(await listen()).toEqual({ ok: true, text: 'Hola, quiero 24.', seconds: 13 })
    const [url, init] = f.mock.calls[0]
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://api.eu.deepgram.com/v1/listen')
    expect(Object.fromEntries(u.searchParams)).toEqual({ model: 'nova-3', language: 'multi', smart_format: 'true', mip_opt_out: 'true', language_hint: 'es' })
    expect(init.headers).toEqual({ Authorization: 'Token k', 'Content-Type': 'audio/ogg' })
  })
  it('hears a doubtful one again in Punjabi and Urdu, and keeps the surest', async () => {
    const say = (transcript: string, confidence: number, languages?: string[]) => ({ results: { channels: [{ alternatives: [{ transcript, confidence, languages }] }] } })
    const service = (byLanguage: Record<string, unknown>) => vi.fn(async (url: any) => {
      const said = byLanguage[new URL(url).searchParams.get('language')!]
      return said ? new Response(JSON.stringify(said)) : new Response('{}', { status: 503 })
    })
    const run = async (byLanguage: Record<string, unknown>, expected = ['es']) => {
      const f = service(byLanguage)
      vi.stubGlobal('fetch', f)
      const heard = await speech.transcribe(audio, { mime: 'audio/ogg', expect: expected })
      return [heard.ok ? heard.text : heard.reason, f.mock.calls.length]
    }
    // Clear Spanish costs one listen.
    expect(await run({ multi: say('Hola', 0.98, ['es']) })).toEqual(['Hola', 1])
    // Punjabi taken for Hindi.
    expect(await run({ multi: say('kucch', 0.81, ['hi']), pa: say('ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 0.95), ur: say('کچھ', 0.6) })).toEqual(['ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 3])
    // Real Hindi stays Hindi.
    expect(await run({ multi: say('नमस्ते', 0.97, ['hi']), pa: say('x', 0.5), ur: say('y', 0.6) })).toEqual(['नमस्ते', 3])
    expect(await run({ multi: say('', 0), pa: say('ਹਾਂ', 0.9), ur: say('', 0) })).toEqual(['ਹਾਂ', 3])
    // The second look failing never costs the first.
    expect(await run({ multi: say('algo', 0.4, ['es']) })).toEqual(['algo', 3])
    expect(await run({ multi: say('', 0) })).toEqual(['silence', 3])
    // The team dictates in Hindi every day.
    expect(await run({ multi: say('भेज दो', 0.9, ['hi']) }, ['hi', 'en', 'es'])).toEqual(['भेज दो', 1])
  })
  it('takes the model from the variable', async () => {
    vi.stubEnv('DEEPGRAM_MODEL', 'nova-4')
    const f = answer({})
    vi.stubGlobal('fetch', f)
    await listen()
    expect(String(f.mock.calls[0][0])).toContain('model=nova-4')
  })
  it('says why there are no words', async () => {
    for (const [status, reason] of [[401, 'key'], [403, 'key'], [402, 'credit'], [429, 'busy'], [400, 'audio'], [503, 'down']] as const) {
      vi.stubGlobal('fetch', answer({ err_code: 'x' }, status))
      expect(await listen()).toMatchObject({ ok: false, reason })
    }
    vi.stubGlobal('fetch', answer({ results: { channels: [{ alternatives: [{ transcript: '' }] }] } }))
    expect(await listen()).toMatchObject({ ok: false, reason: 'silence' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await listen()).toMatchObject({ ok: false, reason: 'down' })
  })
  it('reads credit and minutes, and says so when it may not see the credit', async () => {
    const service = (credit: boolean) => vi.fn(async (url: any) => {
      if (String(url).endsWith('/projects')) return new Response(JSON.stringify({ projects: [{ project_id: 'p' }] }))
      if (String(url).endsWith('/balances')) return credit ? new Response(JSON.stringify({ balances: [{ amount: 150.456, units: 'usd' }, { amount: 5, units: 'USD' }] })) : new Response('{}', { status: 403 })
      return new Response(JSON.stringify({ results: [{ hours: 1.5 }, { hours: 0.25 }] }))
    })
    const now = new Date('2026-12-26T10:00:00Z')
    const f = service(true)
    vi.stubGlobal('fetch', f)
    expect(await speech.usage(now)).toEqual({ ok: true, credit: 155.46, minutes: 105, error: null })
    expect(f.mock.calls.map((c) => String(c[0])).join()).toContain('start=2026-12-01&end=2026-12-26')
    vi.stubGlobal('fetch', service(false))
    expect(await speech.usage(now)).toEqual({ ok: true, credit: null, minutes: 105, error: null })
  })
})
