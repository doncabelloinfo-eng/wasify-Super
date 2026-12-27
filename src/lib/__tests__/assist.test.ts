import { describe, expect, it } from 'vitest'
import { newNumbers } from '@/lib/ai/assist'
import { transcriptLine } from '@/lib/ai/prompt'
import { creditLevel, forPerson, isAudio } from '@/lib/ai/voice'
import { alertPayload, validDevice } from '@/lib/push'
import { countUnread } from '@/lib/window'

describe('newNumbers: figures nobody gave', () => {
  it('finds a price that was made up', () => {
    expect(newNumbers('Sale mañana por 199 €', ['order kal niklega'])).toEqual(['199'])
  })
  it('accepts the same figure in Hindi, Urdu and Arabic digits', () => {
    for (const said of ['२४ units', '۲۴ units', '٢٤ units']) expect(newNumbers('24 unidades', [said])).toEqual([])
  })
  it('accepts another way of writing the same amount', () => {
    expect(newNumbers('Son 1.250,50 €', ['1250.50 euro'])).toEqual([])
    expect(newNumbers('Son 12 €', ['12.00 euro'])).toEqual([])
    expect(newNumbers('A las 17:30', ['17.30 baje'])).toEqual([])
  })
  it('takes figures from the chat as known, and names each new one once', () => {
    expect(newNumbers('24 y 30, sí, 30', ['quiero 24'])).toEqual(['30'])
  })
})

describe('voice notes', () => {
  it('knows what WhatsApp and phones record', () => {
    for (const mime of ['audio/ogg; codecs=opus', 'audio/webm;codecs=opus', 'video/webm', 'audio/mp4', 'audio/amr']) expect(isAudio(mime)).toBe(true)
    for (const mime of ['text/html', 'video/mp4', null]) expect(isAudio(mime)).toBe(false)
  })
  it('sends to a person what has no words or is long', () => {
    expect([null, { error: 'x' }, { text: 'hola', long: true }].map(forPerson)).toEqual([true, true, true])
    expect(forPerson({ text: 'hola', seconds: 9 })).toBe(false)
  })
  it('knows when little credit is left, and never guesses', () => {
    expect([null, 200, 10, 9.99, 0, -1].map(creditLevel)).toEqual([0, 0, 0, 1, 2, 2])
  })
  it('puts the words in the chat Claude reads, marked as a transcript', () => {
    const line = transcriptLine({ id: '1', sender_type: 'customer', content_type: 'audio', content: '', voice: { text: 'quiero 24' }, created_at: '2026-12-26T10:00:00Z' } as any)
    expect(line).toContain('(transcripción automática) quiero 24')
  })
})

describe('alerts on a phone', () => {
  const keys = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') }
  it('accepts the push services browsers use', () => {
    for (const host of ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'wns2-par02p.notify.windows.com', 'web.push.apple.com'])
      expect(validDevice({ endpoint: `https://${host}/x`, keys })).not.toBeNull()
  })
  it('never lets anybody aim our server somewhere else', () => {
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.test/x', 'https://evilfcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'x', 5])
      expect(validDevice({ endpoint, keys })).toBeNull()
    expect(validDevice({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'abc', auth: 'x' } })).toBeNull()
    expect(validDevice(null)).toBeNull()
  })
  it('stays short, on one line, one per chat', () => {
    const p = alertPayload({ title: 'Ana', body: `uno\ndos ${'x'.repeat(400)}`, link: '/inbox?c=1' })
    expect(p.body.startsWith('uno dos')).toBe(true)
    expect(p.body.length).toBe(180)
    expect(p.tag).toBe('/inbox?c=1')
  })
})

it('countUnread adds up each inbox by itself', () => {
  expect(countUnread([{ unread_count: 2, email_unread: 1 }, { unread_count: null, email_unread: 3 }])).toEqual({ whatsapp: 2, email: 4 })
  expect(countUnread(null)).toEqual({ whatsapp: 0, email: 0 })
})
