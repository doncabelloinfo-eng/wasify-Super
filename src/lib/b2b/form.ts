import { sanitizePhone, isValidPhone } from '@/lib/phone'
import type { Segment } from './facts'

/** Meta Instant Form answers → our columns. Pure, so every rule is testable. */

export type MetaLead = {
  id: string
  created_time?: string | number
  form_id?: string
  ad_id?: string
  ad_name?: string
  adset_id?: string
  adset_name?: string
  campaign_id?: string
  campaign_name?: string
  field_data?: Array<{ name: string; values?: string[] }>
  custom_disclaimer_responses?: Array<{ checkbox_key?: string; is_checked?: string | boolean }>
}

export type ParsedLead = {
  name: string | null
  phone: string | null
  email: string | null
  businessType: string | null
  businessName: string | null
  postalCode: string | null
  link: string | null
  provinces: string | null
  salesPoints: string | null
  segment: Segment | null
  /** They told us they have no business at all. */
  noBusiness: boolean
  consent: boolean
  isTest: boolean
}

const norm = (v: string) =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * Digits with the country code. A nine-digit Spanish number typed without it
 * would otherwise be stored as a number from somewhere else.
 */
export function spanishPhone(input: string | null | undefined): string | null {
  let d = sanitizePhone(input)
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 9 && /^[6789]/.test(d)) d = `34${d}`
  return isValidPhone(d) && d.length >= 10 ? d : null
}

/** Five digits, 01–52: anything else is not a Spanish postal code. */
export function spanishPostalCode(input: string | null | undefined): string | null {
  const m = (input ?? '').match(/(?<!\d)(\d{5})(?!\d)/)
  if (!m) return null
  const province = Number(m[1].slice(0, 2))
  return province >= 1 && province <= 52 ? m[1] : null
}

export function segmentFromAnswer(answer: string | null | undefined, formName?: string | null): Segment | null {
  const a = norm(answer ?? '')
  if (/no tengo negocio/.test(a)) return null
  if (/distribuidor|mayorista|cadena/.test(a)) return 'DIS'
  if (/tienda|perfumeria|parafarmacia/.test(a)) return 'TIE'
  if (/peluquer|salon|barber|por mi cuenta|estilista|autonom/.test(a)) return 'SAL'
  // The distributor form only reaches people who tapped a distributor ad.
  return /distrib/.test(norm(formName ?? '')) ? 'DIS' : null
}

export function parseMetaLead(lead: MetaLead, formName?: string | null): ParsedLead {
  const answers = (lead.field_data ?? []).map((f) => ({
    key: norm(f.name),
    value: (f.values ?? []).join(', ').trim(),
  }))
  const isTest = answers.some((a) => a.value.startsWith('<test lead'))

  // First pattern that matches a question wins, so the specific ones go first
  // ("nombre del negocio" before the plain "nombre").
  const pick = (...patterns: RegExp[]) => {
    for (const p of patterns) {
      const hit = answers.find((a) => p.test(a.key) && a.value)
      if (hit) return hit.value
    }
    return null
  }

  const businessType = pick(/tipo de (negocio|empresa)/)
  const link = pick(/instagram|google maps/, /^web|website|web de/)

  return {
    name: pick(/^full name$|nombre completo/, /^first name$/),
    phone: spanishPhone(pick(/whatsapp/, /phone|telefono/)),
    email: pick(/work email/, /email|correo/)?.toLowerCase() ?? null,
    businessType,
    businessName: pick(/nombre de(l| la) (negocio|empresa)/, /company name/),
    postalCode: spanishPostalCode(pick(/codigo postal/, /post code|zip/)),
    link,
    provinces: pick(/provincia/),
    salesPoints: pick(/puntos de venta/),
    segment: segmentFromAnswer(businessType, formName),
    noBusiness: /no tengo negocio/.test(norm(businessType ?? '')),
    // Meta sends "1" for a ticked box. A form without one gives no consent.
    consent: (lead.custom_disclaimer_responses ?? []).some((r) => r.is_checked === true || r.is_checked === '1' || r.is_checked === 'true'),
    isTest,
  }
}
