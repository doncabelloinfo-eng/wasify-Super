import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { listen } from '@/lib/supabase/client'

/**
 * Live updates, against the real Supabase library and a pretend server. Without
 * the login in the first message the server connects and then stays silent.
 */

const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
const inAnHour = Math.floor(Date.now() / 1000) + 3600
const token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'u1', role: 'authenticated', exp: inAnHour })}.sig`

type Sent = { topic: string; event: string; payload: any }

function pretendServer() {
  const sent: Sent[] = []
  class Socket {
    readyState = 0
    binaryType = 'arraybuffer'
    onopen: any; onmessage: any; onclose: any; onerror: any
    constructor() {
      setTimeout(() => { this.readyState = 1; this.onopen?.({}) }, 30)
    }
    send(raw: string) {
      const m = JSON.parse(raw)
      const [join_ref, ref, topic, event, payload] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event, m.payload]
      if (event !== 'heartbeat') sent.push({ topic, event, payload })
      const reply = { status: 'ok', response: { postgres_changes: (payload?.config?.postgres_changes ?? []).map((c: object, i: number) => ({ ...c, id: i + 1 })) } }
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(Array.isArray(m) ? [join_ref, ref, topic, 'phx_reply', reply] : { join_ref, ref, topic, event: 'phx_reply', payload: reply }) }), 5)
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  }
  const session = { access_token: token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: inAnHour, user: { id: 'u1' } }
  const sb = createClient('http://localhost:9', 'anon-key', {
    auth: { storage: { getItem: async () => JSON.stringify(session), setItem: async () => {}, removeItem: async () => {} }, autoRefreshToken: false },
    realtime: { transport: Socket as any },
  })
  return { sb: sb as any, sent, joins: () => sent.filter((m) => m.event === 'phx_join') }
}

const messages = (c: any) => c.on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, () => {})
const settle = () => new Promise((r) => setTimeout(r, 150))

afterEach(() => vi.restoreAllMocks())

describe('live updates', () => {
  it('shows who is logged in with the first message', async () => {
    const { sb, joins } = pretendServer()
    const stop = listen('inbox', messages, sb)
    await settle()
    expect(joins()).toHaveLength(1)
    expect(joins()[0].payload.access_token).toBe(token)
    stop()
  })

  it('never connects for a page that has already been left', async () => {
    const { sb, joins } = pretendServer()
    listen('inbox', messages, sb)()
    await settle()
    expect(joins()).toHaveLength(0)
  })

  it('listens again at once under a new name', async () => {
    const { sb, joins } = pretendServer()
    const first = listen('ai-1', messages, sb)
    await settle()
    first()
    const second = listen('ai-1', messages, sb)
    await settle()
    expect(joins()).toHaveLength(2)
    expect(new Set(joins().map((j) => j.topic)).size).toBe(2)
    expect(joins()[1].payload.access_token).toBe(token)
    second()
  })

  it('still connects when the login cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sb, joins } = pretendServer()
    vi.spyOn(sb.realtime, 'setAuth').mockRejectedValueOnce(new Error('no storage'))
    const stop = listen('inbox', messages, sb)
    await settle()
    expect(joins()).toHaveLength(1)
    expect(warn).toHaveBeenCalled()
    stop()
  })

  it('has one place where a page starts to listen', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
      const path = join(dir, f)
      return statSync(path).isDirectory() ? (f === '__tests__' ? [] : files(path)) : /\.tsx?$/.test(f) ? [path] : []
    })
    const direct = files(join(process.cwd(), 'src')).filter((f) => /\.channel\(/.test(readFileSync(f, 'utf8')) && !f.replace(/\\/g, '/').endsWith('lib/supabase/client.ts'))
    expect(direct, 'use listen() from lib/supabase/client').toEqual([])
  })
})
