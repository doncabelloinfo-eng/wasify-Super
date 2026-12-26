import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@/lib/whatsapp/send', () => ({
  sendWhatsApp: vi.fn(async () => ({ ok: true, wamid: 'wamid.out', usedPhone: '34600000000' })),
  sendTemplate: vi.fn(async () => ({ ok: true, wamid: 'wamid.tpl', usedPhone: '34600000000' })),
  resolveApprovedTemplate: vi.fn(),
}))
vi.mock('@/lib/shopify/admin', () => ({
  getShopifyConfig: vi.fn(async () => null),
  retagOrder: vi.fn(),
  configByStoreDomain: vi.fn(),
}))

import { sendWhatsApp } from '@/lib/whatsapp/send'
import { dispatchInbound, type InboundHandlers } from '@/lib/engines/dispatch'
import { runAutomationsForInbound } from '@/lib/engines/automations'
import { runChatbotForInbound } from '@/lib/engines/chatbot'
import { findStopKeyword, handleRecoveryOptOut } from '@/lib/engines/recovery'
import type { InboundCtx } from '@/lib/engines/types'
import { MAX_MEDIA_BYTES, mediaStoragePath, saveInboundMedia } from '@/lib/whatsapp/media'
import { mediaPath, mediaSrc, toMediaRef } from '@/lib/whatsapp/media-ref'

type Op = { table: string; kind: string; value?: any }

/** Just enough of the Supabase query builder: canned rows in, writes recorded. */
function fakeDb(rows: Record<string, any[]> = {}) {
  const ops: Op[] = []
  const db: any = {
    ops,
    from(table: string) {
      const filters: Array<[string, unknown]> = []
      const result = () => (rows[table] ?? []).filter((r) => filters.every(([k, v]) => !(k in r) || r[k] === v))
      const q: any = {}
      for (const m of ['select', 'in', 'order', 'limit', 'lte', 'not']) q[m] = () => q
      q.eq = (k: string, v: unknown) => (filters.push([k, v]), q)
      for (const kind of ['insert', 'update', 'upsert', 'delete']) {
        q[kind] = (value?: any) => (ops.push({ table, kind, value }), q)
      }
      q.maybeSingle = q.single = async () => ({ data: result()[0] ?? null, error: null })
      q.then = (ok: any, bad: any) =>
        Promise.resolve({ data: result(), count: result().length, error: null }).then(ok, bad)
      return q
    },
  }
  return db
}

const ctxWith = (db: any, over: Partial<InboundCtx> = {}): InboundCtx => ({
  db,
  userId: 'u1',
  contactId: 'c1',
  conversationId: 'conv1',
  phone: '34600000000',
  text: 'hola',
  interactiveReplyId: null,
  ...over,
})

const openConversation = { id: 'conv1', last_inbound_at: new Date().toISOString(), assigned_to: null }

beforeEach(() => {
  vi.mocked(sendWhatsApp).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('inbound dispatch', () => {
  function handlers(over: Partial<Record<keyof InboundHandlers, any>> = {}) {
    const calls: string[] = []
    const make = (name: string, result: any) => async (ctx: InboundCtx) => {
      calls.push(name)
      return typeof result === 'function' ? result(ctx) : result
    }
    const base = { optOut: false, cod: false, flow: false, automations: false, chatbot: true, ...over }
    const h = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, make(k, v)])) as InboundHandlers
    return { h, calls }
  }
  const boom = () => {
    throw new Error('boom')
  }

  it('checks STOP before anything that could reply, and then nothing replies', async () => {
    const { h, calls } = handlers({ optOut: true })
    expect(await dispatchInbound(ctxWith(null), h)).toBe('opted_out')
    expect(calls[0]).toBe('optOut')
    expect(calls).not.toContain('flow')
    expect(calls).not.toContain('automations')
    expect(calls).not.toContain('chatbot')
  })

  it('stays silent when the STOP check itself fails', async () => {
    const { h, calls } = handlers({ optOut: boom })
    expect(await dispatchInbound(ctxWith(null), h)).toBe('opted_out')
    expect(calls).not.toContain('chatbot')
  })

  it('still settles a COD answer from someone who opted out', async () => {
    const { h, calls } = handlers({ optOut: true, cod: true })
    await dispatchInbound(ctxWith(null), h)
    expect(calls).toEqual(['optOut', 'cod'])
  })

  it.each([
    ['cod', 'cod', ['optOut', 'cod']],
    ['flow', 'flow', ['optOut', 'cod', 'flow']],
    ['automations', 'automation', ['optOut', 'cod', 'flow', 'automations']],
  ])('ends the chain once %s has answered', async (name, outcome, expected) => {
    const { h, calls } = handlers({ [name]: true })
    expect(await dispatchInbound(ctxWith(null), h)).toBe(outcome)
    expect(calls).toEqual(expected)
  })

  it('keeps the chatbot quiet when an automation replied and then crashed', async () => {
    const { h, calls } = handlers({
      automations: (ctx: InboundCtx) => {
        ctx.reply!.by = 'a1'
        boom()
      },
    })
    expect(await dispatchInbound(ctxWith(null), h)).toBe('automation')
    expect(calls).not.toContain('chatbot')
  })

  it('lets the chatbot answer when an earlier handler crashed without replying', async () => {
    const { h } = handlers({ flow: boom, automations: boom })
    expect(await dispatchInbound(ctxWith(null), h)).toBe('chatbot')
  })
})

describe('one automation reply per message', () => {
  const automation = (id: string) => ({ id, name: id, trigger_type: 'new_message_received', is_active: true })
  const step = (automation_id: string, position: number, action_type: string, config: any) => ({
    automation_id, position, action_type, config,
  })
  const sent = () => vi.mocked(sendWhatsApp).mock.calls.map(([, , p]) => (p as any).body)

  it('lets the first matching automation answer and the second only tag', async () => {
    const db = fakeDb({
      automations: [automation('a1'), automation('a2')],
      conversations: [openConversation],
      automation_steps: [
        step('a1', 0, 'send_message', { body: 'one' }),
        step('a1', 1, 'send_message', { body: 'one again' }),
        step('a2', 0, 'send_message', { body: 'two' }),
        step('a2', 1, 'add_tag', { tag_id: 't1' }),
      ],
    })
    expect(await runAutomationsForInbound(ctxWith(db, { reply: { by: null } }))).toBe(true)
    expect(sent()).toEqual(['one', 'one again'])
    expect(db.ops.some((o: Op) => o.table === 'contact_tags' && o.kind === 'upsert')).toBe(true)
  })

  it('reports no reply for an automation that only tags', async () => {
    const db = fakeDb({
      automations: [automation('a1')],
      automation_steps: [step('a1', 0, 'add_tag', { tag_id: 't1' })],
    })
    expect(await runAutomationsForInbound(ctxWith(db, { reply: { by: null } }))).toBe(false)
  })

  it('does not count a send that Meta refused as an answer', async () => {
    vi.mocked(sendWhatsApp).mockResolvedValueOnce({ ok: false, error: 'refused' })
    const db = fakeDb({
      automations: [automation('a1')],
      conversations: [openConversation],
      automation_steps: [step('a1', 0, 'send_message', { body: 'one' })],
    })
    expect(await runAutomationsForInbound(ctxWith(db, { reply: { by: null } }))).toBe(false)
  })
})

describe('STOP words', () => {
  it.each(['baja', 'BAJA.', 'Quiero darme de baja', 'stop', 'parar por favor'])('reads "%s" as a stop', (t) => {
    expect(findStopKeyword(t)).not.toBeNull()
  })

  it.each(['no', 'no gracias', 'Calle Mayor 3, planta baja', 'en temporada baja compramos menos'])(
    'does not read "%s" as a stop',
    (t) => expect(findStopKeyword(t)).toBeNull()
  )

  it('still hears a real stop next to an address', () => {
    expect(findStopKeyword('Planta baja. Y dadme de baja')).toBe('baja')
  })

  it('falls back to the defaults when the saved list is empty', () => {
    expect(findStopKeyword('baja', [])).toBe('baja')
  })

  it('suppresses the number and cancels everything already queued', async () => {
    const db = fakeDb()
    expect(await handleRecoveryOptOut(ctxWith(db, { text: 'baja' }))).toBe(true)
    const did = (table: string, kind: string) => db.ops.find((o: Op) => o.table === table && o.kind === kind)
    expect(did('suppression_list', 'upsert')).toBeTruthy()
    expect(did('automation_pending', 'delete')).toBeTruthy()
    expect(did('flow_runs', 'update')!.value.status).toBe('abandoned')
  })
})

describe('photos without text', () => {
  const photo = { type: 'image' as const, ref: toMediaRef('u1/m1.jpg'), mime: 'image/jpeg', filename: null }
  const dbWith = (config: any, conv: any = openConversation) =>
    fakeDb({ chatbot_config: [config], conversations: [conv], chatbot_rules: [{ id: 'r', keywords: ['x'] }] })

  it('hands a captionless photo to the agent, file included', async () => {
    const agent = vi.fn(async () => true)
    const db = dbWith({ ai_enabled: true, rules_enabled: true, faq_enabled: true })
    expect(await runChatbotForInbound(ctxWith(db, { text: '', media: photo }), agent)).toBe(true)
    expect(agent).toHaveBeenCalledWith(expect.objectContaining({ media: photo }))
  })

  it('leaves the agent out while AI is off or a person owns the chat', async () => {
    const agent = vi.fn(async () => true)
    const ctx = (db: any) => ctxWith(db, { text: '', media: photo })
    await runChatbotForInbound(ctx(dbWith({ ai_enabled: false })), agent)
    await runChatbotForInbound(ctx(dbWith({ ai_enabled: true }, { ...openConversation, assigned_to: 'g' })), agent)
    expect(agent).not.toHaveBeenCalled()
  })

  it('ignores a message with neither text nor file', async () => {
    const agent = vi.fn(async () => true)
    expect(await runChatbotForInbound(ctxWith(dbWith({ ai_enabled: true }), { text: ' ' }), agent)).toBe(false)
    expect(agent).not.toHaveBeenCalled()
  })
})

describe('inbound media storage', () => {
  const args = { userId: 'u1', mediaId: '123', token: 't' }
  const storage = (error: any = null) => {
    const upload = vi.fn(async (..._args: any[]) => ({ data: {}, error }))
    const from = vi.fn(() => ({ upload }))
    return { db: { storage: { from } } as any, from, upload }
  }
  function meta(size: number, body = new Uint8Array(size)) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('graph.facebook.com')
        ? new Response(JSON.stringify({ url: 'https://cdn.test/f', mime_type: 'image/jpeg', file_size: size }))
        : new Response(body)
    ))
  }

  it('keeps a file over the old 4 MB limit, in the private bucket', async () => {
    const size = 6 * 1024 * 1024
    meta(size)
    const { db, from, upload } = storage()
    const saved = await saveInboundMedia(db, args)
    expect(saved).toEqual({ ok: true, ref: 'storage://wa-media/u1/123.jpg', mime: 'image/jpeg', size })
    expect(from).toHaveBeenCalledWith('wa-media')
    // Meta retries overwrite the same file instead of leaving a second copy.
    expect(upload.mock.calls[0][2]).toMatchObject({ upsert: true })
  })

  it('refuses an oversized file before downloading it', async () => {
    meta(MAX_MEDIA_BYTES + 1, new Uint8Array(1))
    const { db, upload } = storage()
    expect(await saveInboundMedia(db, args)).toMatchObject({ ok: false })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(upload).not.toHaveBeenCalled()
  })

  it('reports a storage failure instead of throwing', async () => {
    meta(10)
    expect(await saveInboundMedia(storage({ message: 'Bucket not found' }).db, args)).toEqual({
      ok: false,
      reason: 'Storage refused the file: Bucket not found',
    })
  })

  it('cannot be steered into another folder by a media id', () => {
    expect(mediaStoragePath('u1', '../u2/x', 'audio/ogg; codecs=opus')).toBe('u1/u2x.ogg')
  })

  it('opens stored files through the signed-in route, and older rows as they are', () => {
    expect(mediaSrc({ id: 'm1', media_url: toMediaRef('u1/1.jpg') })).toBe('/api/media/m1')
    expect(mediaSrc({ id: 'm1', media_url: 'data:image/png;base64,AA' })).toBe('data:image/png;base64,AA')
    expect(mediaSrc({ id: 'm1', media_url: null })).toBeNull()
    expect(mediaPath('https://evil.test/x')).toBeNull()
  })

  it('creates the bucket private and fences each merchant into their folder', () => {
    const schema = readFileSync(join(process.cwd(), 'supabase/schema.sql'), 'utf8')
    expect(schema).toContain("values ('wa-media', 'wa-media', false, 52428800)")
    expect(schema.match(/\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/g)).toHaveLength(2)
  })
})
