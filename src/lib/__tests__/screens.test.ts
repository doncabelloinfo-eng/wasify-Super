import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { kindLabel, isTeamTemplate, templateFields, templateTitle, trackingLink } from '@/lib/b2b/facts'
import { withoutTags } from '@/lib/email/text'
import { previewText } from '@/lib/preview'

describe('tracking link', () => {
  it('takes an address or a Correos number', () => {
    expect(trackingLink('https://track.me/1')).toBe('https://track.me/1')
    expect(trackingLink('http://track.me/1')).toBe('https://track.me/1')
    expect(trackingLink('track.me/1')).toBe('https://track.me/1')
    expect(trackingLink(' pk1234567890123456789012 ')).toMatch(/tracking-number=PK1234567890123456789012$/)
  })
  it('refuses anything else', () => {
    for (const bad of ['', null, 'not yet', 'javascript:alert(1)', '12345']) expect(trackingLink(bad)).toBeNull()
  })
})

describe('words the team reads', () => {
  it('names a message without words', () => {
    expect(previewText('[audio]')).toBe('Voice message')
    expect(previewText('[something_new]')).toBe('Message')
    expect(previewText('Hola [1]')).toBe('Hola [1]')
    expect(previewText(null)).toBe('')
  })
  it('names a template by what it is for', () => {
    expect(templateTitle('b2b_m4_verificado')).toBe(kindLabel('M4'))
    expect(templateTitle('winback_45d_es')).toBe('Winback 45d es')
    expect(isTeamTemplate('b2b_team_alert')).toBe(true)
    expect(isTeamTemplate('b2b_m4_verificado')).toBe(false)
  })
  it('fills in what it knows, and knows only our own templates', () => {
    const fields = templateFields({ name: 'b2b_m5_kit_enviado' }, { business_name: 'Salón Ana', tracking_url: 'https://x.es/1' }, 'Ana López')
    expect(fields?.map((f) => f.value)).toContain('https://x.es/1')
    expect(templateFields({ name: 'winback_45d_es' }, null, 'Ana')).toBeNull()
    expect(templateFields({ name: 'winback_45d_es', vars: ['first_name'] }, null, 'ana lópez')).toEqual([{ label: 'First name', value: 'Ana' }])
  })
  it('takes tags out of a text, not addresses', () => {
    expect(withoutTags('Hola <b>Bea</b><br/>').replace(/\s+/g, ' ').trim()).toBe('Hola Bea')
    expect(withoutTags('Ana <ana@salon.es> 1 < 2')).toBe('Ana <ana@salon.es> 1 < 2')
  })
})

describe('consent history', () => {
  it('names every event the app writes, so a form is never shown as a stop', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/(app)/contacts/page.tsx'), 'utf8')
    for (const event of ['opt_in', 'opt_out', 'resubscribe', 'lead_contact']) expect(page).toMatch(new RegExp(`${event}: '`))
  })
})
