import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { kindLabel, isTeamTemplate, stageMessages, templateFields, templateTitle, trackingLink } from '@/lib/b2b/facts'
import { withoutTags } from '@/lib/email/text'
import { previewText } from '@/lib/preview'

describe('the messages a stage change sends', () => {
  const kinds = (lead: Parameters<typeof stageMessages>[0], to: Parameters<typeof stageMessages>[1]) => stageMessages(lead, to).map((m) => m.kind)

  it('says nothing about a parcel before there is a tracking link', () => {
    expect(kinds({ segment: 'SAL' }, 'kit_enviado')).toEqual([])
    expect(kinds({ segment: 'SAL', tracking_url: 'https://x.es/1' }, 'kit_enviado')).toEqual(['M5'])
  })
  it('leaves a distributor to a person', () => {
    expect(kinds({ segment: 'DIS' }, 'verificado')).toEqual([])
    expect(kinds({ segment: 'DIS', tracking_url: 'https://x.es/1' }, 'kit_enviado')).toEqual([]) // no kit for them
    expect(kinds({ segment: 'SAL' }, 'verificado')).toEqual(['M4'])
  })
  it('offers what fits the account they have', () => {
    expect(kinds({ segment: 'SAL' }, 'kit_recibido')).toEqual(['M6', 'M7'])
    expect(kinds({ segment: 'SAL', shopify_company_id: 'gid://1' }, 'kit_recibido')).toEqual(['M6'])
    expect(kinds({ segment: 'SAL', account_active_at: '2026-12-01' }, 'kit_recibido')).toEqual(['M6', 'M9'])
  })
  it('gives a shop its kit inside the first order, so asks its opinion after it', () => {
    expect(kinds({ segment: 'TIE' }, 'verificado')).toEqual(['M4'])
    expect(kinds({ segment: 'TIE' }, 'primer_pedido')).toEqual(['M8', 'M6'])
    expect(kinds({ segment: 'TIE' }, 'kit_recibido')).toEqual(['M6'])
    expect(kinds({ segment: 'SAL' }, 'primer_pedido')).toEqual(['M8'])
  })
  it('promises no kit before the type of business is known', () => {
    expect(kinds({ segment: null }, 'verificado')).toEqual([])
  })
  it('sends nothing for a stage without a message', () => {
    expect(kinds({ segment: 'SAL' }, 'no_cualificado')).toEqual([])
  })
})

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
    const fields = templateFields('b2b_m5_kit_enviado', { business_name: 'Salón Ana', tracking_url: 'https://x.es/1' }, 'Ana López')
    expect(fields?.map((f) => f.value)).toContain('https://x.es/1')
    expect(templateFields('winback_45d_es', null, 'Ana')).toBeNull()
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
