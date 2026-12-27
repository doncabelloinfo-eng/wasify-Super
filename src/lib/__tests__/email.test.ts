import crypto from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { splitHistory } from '@/lib/ai/agent'
import { conversationBrief, transcriptLine } from '@/lib/ai/prompt'
import { MESSAGES, baseKind, emailBody, isEmailKind, kindLabel } from '@/lib/b2b/facts'
import { namedMessage } from '@/lib/workflows/message'
import { isMessageKind } from '@/lib/b2b/jobs'
import { companyExternalId, companyNote } from '@/lib/b2b/shopify'
import { sendViaResend, validSignature } from '@/lib/email/resend'
import { cleanEmail, displayName, htmlToText, isAutomatic, newPartOf, replySubject, stopLine, textToHtml } from '@/lib/email/text'
import { contactAddress, contactLabel } from '@/lib/phone'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

describe('email addresses and subjects', () => {
  it('reads an address with or without a name', () => {
    expect(cleanEmail('Ana Ruiz <Ana@Salon.ES>')).toBe('ana@salon.es')
    expect(cleanEmail(' ana@salon.es ')).toBe('ana@salon.es')
    for (const bad of ['ana', 'ana@salon', 'a b@salon.es', 'ana@salon.es, x@y.es', '', null]) expect(cleanEmail(bad)).toBeNull()
    expect(displayName('"Ana Ruiz" <ana@salon.es>')).toBe('Ana Ruiz')
    expect(displayName('ana@salon.es <ana@salon.es>')).toBeNull()
    expect(displayName('ana@salon.es')).toBeNull()
  })
  it('answers a subject once', () => {
    expect(replySubject('Tu kit')).toBe('Re: Tu kit')
    expect(replySubject('RE: Tu kit')).toBe('RE: Tu kit')
    expect(replySubject(null)).toBe('')
  })
})

describe('what somebody wrote', () => {
  it.each([
    ['Sí, me interesa.\n\nEl vie, 26 dic 2026 a las 10:00, Don Cabello (<ventas@b2b.example>) escribió:\n> Hola Ana'],
    ['Sí, me interesa.\n\nEl vie, 26 dic 2026 a las 10:00, Don Cabello <\nventas@b2b.example> escribió:\n\n> Hola Ana'],
    ['Sí, me interesa.\n\nDe: Don Cabello <ventas@b2b.example>\nEnviado: viernes, 26 de diciembre de 2026\nPara: Ana\nAsunto: Tu kit\n\nHola Ana'],
    ['Sí, me interesa.\n\n-----Mensaje original-----\nHola Ana'],
    ['Sí, me interesa.\n\nOn Fri, Dec 26, 2026 at 10:00 AM Don Cabello wrote:\n> Hola Ana'],
    ['Sí, me interesa.\n\n\n ---- On Sun, 27 Dec 2026 02:16:31 +0500  ventas@b2b.example wrote ----\n\nHola Ana'],
    ['Sí, me interesa.\n\n---- El dom, 27 dic 2026 02:16:31 +0100 Don Cabello\n<ventas@b2b.example> escribió ----\nHola Ana'],
  ])('drops the copy of our own email', (text) => {
    expect(newPartOf(text)).toBe('Sí, me interesa.')
  })
  it('keeps an answer written under the quote', () => {
    expect(newPartOf('> Hola Ana\n\nSí, me interesa.')).toContain('Sí, me interesa.')
  })
  it('turns HTML into readable text', () => {
    expect(htmlToText('<html><head><style>p{}</style></head><body><p>Hola&nbsp;equipo,</p><p>5 &lt; 6 &euro;<br>Ana</p></body></html>')).toBe('Hola equipo,\n5 < 6 €\nAna')
    expect(htmlToText('<div>Sí</div><div class="gmail_quote">El vie… <blockquote>Hola</blockquote></div>')).toBe('Sí')
  })
  it('never lets text become HTML', () => {
    const html = textToHtml('<script>alert(1)</script>\n\nMira https://x.es/a?b=1&c=2.')
    expect(html).not.toContain('<script>')
    expect(html).toContain('href="https://x.es/a?b=1&amp;c=2"')
  })
  it('knows a machine from a person', () => {
    expect(isAutomatic({ 'Auto-Submitted': 'auto-replied' }, 'ana@salon.es')).toBe(true)
    expect(isAutomatic({ 'List-Unsubscribe': '<x>' }, 'news@shop.es')).toBe(true)
    expect(isAutomatic({}, 'MAILER-DAEMON@x.es')).toBe(true)
    expect(isAutomatic({ 'Auto-Submitted': 'no' }, 'ana@salon.es')).toBe(false)
  })
  it('does not read BAJA out of a signature', () => {
    expect(stopLine('Re: Tu kit', 'Quiero el kit.\n\nAna\nPara darse de baja escriba a legal@x.es')).toBe('Quiero el kit.')
    expect(stopLine('BAJA', '')).toBe('BAJA')
    expect(stopLine('Re: Tu kit', `${'x'.repeat(90)} baja`)).toBe('')
  })
})

describe('Resend', () => {
  const secret = `whsec_${Buffer.from('a test secret').toString('base64')}`
  const signed = (raw: string, at: number, key = 'a test secret') => {
    const t = String(Math.floor(at / 1000))
    const s = crypto.createHmac('sha256', key).update(`msg_1.${t}.${raw}`).digest('base64')
    return new Headers({ 'svix-id': 'msg_1', 'svix-timestamp': t, 'svix-signature': `v1,AAAA v1,${s}` })
  }
  it('accepts only its own fresh signature', () => {
    const now = Date.now()
    expect(validSignature(secret, signed('{}', now), '{}', now)).toBe(true)
    expect(validSignature(secret, signed('{}', now), '{"a":1}', now)).toBe(false)
    expect(validSignature(secret, signed('{}', now, 'other'), '{}', now)).toBe(false)
    expect(validSignature(secret, signed('{}', now - 600_000), '{}', now)).toBe(false)
    expect(validSignature('', signed('{}', now, ''), '{}', now)).toBe(false)
    expect(validSignature(secret, new Headers(), '{}', now)).toBe(false)
  })
  it('sends one repeat key per message and explains a refusal', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ name: 'daily_quota_exceeded', message: 'x' }), { status: 429 }))
    const res = await sendViaResend('re_x', { from: 'a@b.es', to: 'c@d.es', subject: 's', text: 't', html: 'h' }, 'lead:E:M1')
    expect(res).toMatchObject({ ok: false, status: 429 })
    expect(!res.ok && res.error).toContain('daily')
    expect((fetchMock.mock.calls[0][1]!.headers as any)['Idempotency-Key']).toBe('lead:E:M1')
    fetchMock.mockRestore()
  })
})

describe('the flow by email', () => {
  it('names a message the same on both channels', () => {
    expect(['M1', 'E:M1', 'M10:77', 'E:M10:77'].map(baseKind)).toEqual(['M1', 'M1', 'M10', 'M10'])
    expect(isEmailKind('E:M1') && !isEmailKind('M1')).toBe(true)
    expect(kindLabel('E:M10:77')).toBe('Reorder')
    expect(namedMessage('E:M6', 'TIE')?.config.template_name).toBe(MESSAGES.M6_TIE.template)
    for (const k of ['M1', 'E:M1', 'M10:77', 'W2', 'M8B']) expect(isMessageKind(k), k).toBe(true)
    for (const k of ['CAPI:nuevo', 'SHOPIFY_REQUEST']) expect(isMessageKind(k), k).toBe(false)
  })
  it('gives every message a subject and a signature', () => {
    for (const [k, def] of Object.entries(MESSAGES)) expect(def.subject.length, k).toBeGreaterThan(5)
    expect(emailBody('Hola')).toMatch(/^Hola\n\n.+\n\nEquipo Don Cabello$/)
  })
  it('lets Resend and the unsubscribe link in without a session', () => {
    const middleware = read('src/middleware.ts')
    expect(middleware).toContain("'/api/email/webhook'")
    expect(middleware).toContain("'/api/email/unsubscribe'")
    const route = read('src/app/api/email/webhook/route.ts')
    expect(route.indexOf('validSignature(')).toBeLessThan(route.indexOf('JSON.parse('))
  })
  it('keeps the email key on the server', () => {
    const config = read('src/app/api/b2b/config/route.ts')
    expect(config).toMatch(/const \{ page_access_token, capi_access_token, email_api_key, email_webhook_secret, verify_token, \.\.\.open \}/)
  })
})

describe('two threads with one person', () => {
  const m = (id: string, sender_type: string, channel: string, s: number) => ({ id, sender_type, channel, content_type: 'text', content: id, created_at: new Date(s * 1000).toISOString() })
  const chat = [m('wa1', 'customer', 'whatsapp', 1), m('mail1', 'customer', 'email', 2), m('wa2', 'bot', 'whatsapp', 3), m('mail2', 'customer', 'email', 4)]
  it('an answer on WhatsApp does not answer an email', () => {
    expect(splitHistory(chat, 'mail2', 'email').fresh.map((x) => x.id)).toEqual(['mail1', 'mail2'])
    expect(splitHistory(chat, 'wa1').fresh.map((x) => x.id)).toEqual(['wa1'])
    expect(splitHistory(chat, 'mail2', 'email').history.map((x) => x.id)).toEqual(['wa1', 'wa2'])
  })
  it('tells the agent which channel it is writing for', () => {
    const brief = (channel?: 'email') => conversationBrief({ contact: { name: 'Ana' }, lead: null, history: [], fresh: [m('x', 'customer', 'email', 1)], olderMessages: 0, now: new Date(), channel })
    expect(brief('email')).toContain('será la respuesta al email')
    expect(brief()).toContain('tal cual por WhatsApp')
    expect(transcriptLine({ ...m('x', 'customer', 'email', 1), email_subject: 'Kit' })).toContain('por email (asunto: Kit)')
  })
  it('names a contact without a phone number', () => {
    expect(contactLabel({ name: null, phone: '', email: 'ana@salon.es' })).toBe('ana@salon.es')
    expect(contactLabel(null)).toBe('—')
    expect(contactAddress({ phone: '34600123456', email: 'ana@salon.es' })).toBe('+34 600 123 456')
  })
})

describe('company request', () => {
  it('carries the lead’s own answers and says it is not approved', () => {
    const note = companyNote({ id: '1', form_name: 'KIT', campaign_name: 'ES', segment: 'SAL', postal_code: '28013', link: '@ana' })
    expect(note).toContain('No permission to order yet')
    expect(note).toContain('Source: form KIT · ES')
    expect(note).toContain('Postal code: 28013')
    expect(note).not.toContain('NIF')
    expect(companyExternalId('abc')).toBe('lead-abc')
  })
  it('never sends the contact along with the company, which would let it order', () => {
    const source = read('src/lib/b2b/shopify.ts')
    expect(source).not.toMatch(/companyContact:\s*\{/)
    // Permission is given in one place only, and that place is not the sync.
    expect(source.split('companyContactAssignRole(').length).toBe(2)
    expect(source.indexOf('companyContactAssignRole(')).toBeGreaterThan(source.indexOf('export async function openAccount'))
  })
  it('looks at B2B orders before the consumer switch, and nothing else', () => {
    const route = read('src/app/api/shopify/webhook/route.ts')
    expect(route.indexOf('handleB2bOrder(')).toBeGreaterThan(0)
    expect(route.indexOf('handleB2bOrder(db')).toBeLessThan(route.indexOf('Not even the log keeps the payload'))
  })
})
