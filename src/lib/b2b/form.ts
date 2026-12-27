import { sanitizePhone, isValidPhone } from '@/lib/phone'
import { spanishTaxId } from '@/lib/spain'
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

/** A checkbox of the chosen form as Meta describes it, and what a tick in it allows. */
export type ConsentBox = { key: string; text: string; required: boolean; use: 'contact' | 'call' | null }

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
  address: string | null
  city: string | null
  taxId: string | null
  segment: Segment | null
  /** No business, or no premises. The form closes for them, so this is the second lock. */
  notALead: boolean
  /** WhatsApp and email about their request. */
  consent: boolean
  /** Phone calls, an AI voice included. Never follows from the other one. */
  callConsent: boolean
  isTest: boolean
}

const norm = (v: string) =>
  v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Meta may send the key of a choice ("peluquería_o_salón") instead of its words. */
const words = (v: string | null) => (v && !/\s/.test(v) ? v.replace(/_/g, ' ').trim() : v)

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

const isNotALead = (answer: string | null) => /no tengo negocio|por mi cuenta|sin local/.test(norm(answer ?? ''))

/** From the answer alone: there is one form for everybody, so its name says nothing. */
export function segmentFromAnswer(answer: string | null | undefined): Segment | null {
  const a = norm(answer ?? '')
  if (isNotALead(a)) return null
  if (/distribuidor|mayorista|cadena/.test(a)) return 'DIS'
  if (/tienda|perfumeria|parafarmacia/.test(a)) return 'TIE'
  if (/peluquer|salon|barber/.test(a)) return 'SAL'
  return null
}

/**
 * What a checkbox is for, from its own words. Calls count only from an
 * optional box: a box nobody can leave empty is not a free choice.
 */
export function boxUse(text: string, required: boolean): ConsentBox['use'] {
  const t = norm(text)
  if (required) return /whatsapp|email|correo/.test(t) ? 'contact' : null
  return /\bllam|\bvoz\b/.test(t) ? 'call' : null
}

export function parseMetaLead(lead: MetaLead, boxes: ConsentBox[] = []): ParsedLead {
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

  /** Ticked, not ticked ("" from Meta), or undefined when Meta does not mention the box. */
  const ticked = (key: string) => {
    const said = (lead.custom_disclaimer_responses ?? []).find((r) => r.checkbox_key === key)
    return said && (said.is_checked === true || said.is_checked === '1' || said.is_checked === 'true')
  }

  const businessType = words(pick(/tipo de (negocio|empresa)/))
  const link = pick(/instagram|google maps/, /^web|website|web de/)

  return {
    name: pick(/^full name$|nombre completo|nombre y apellido/, /^first name$|^nombre$/),
    phone: spanishPhone(pick(/whatsapp/, /phone|telefono/)),
    email: pick(/work email/, /email|correo/)?.toLowerCase() ?? null,
    businessType,
    businessName: pick(/nombre de(l| la) (negocio|empresa)/, /company name/),
    postalCode: spanishPostalCode(pick(/codigo postal/, /post code|zip/)),
    link,
    provinces: pick(/provincia/),
    salesPoints: words(pick(/puntos de venta/)),
    address: pick(/^street address$/, /^(direccion|domicilio)(?!.*(correo|email|web))/, /^calle/),
    city: pick(/^city$/, /ciudad|localidad|poblacion|municipio/),
    taxId: ((v) => spanishTaxId(v) ?? v)(pick(/\b(nif|cif|nie)\b/)),
    segment: segmentFromAnswer(businessType),
    notALead: isNotALead(businessType),
    // Meta's guide speaks of the answers to OPTIONAL boxes only. A required one
    // that is not mentioned was ticked, or the form could not have been sent.
    consent: boxes.some((b) => b.use === 'contact' && (ticked(b.key) ?? b.required)),
    callConsent: boxes.some((b) => b.use === 'call' && ticked(b.key) === true),
    isTest,
  }
}

export type FormQuestion = { key: string; label?: string; type?: string; options?: Array<{ key?: string; value?: string }> }

const SAMPLE: Record<string, string> = { PHONE: '612345678', WHATSAPP_NUMBER: '612345678', EMAIL: 'ana@example.com', WORK_EMAIL: 'ana@example.com' }
const NEEDED: Array<[keyof ParsedLead, string]> = [
  ['businessType', 'type of business'], ['businessName', 'business name'], ['postalCode', 'postal code'],
  ['name', 'full name'], ['phone', 'phone'], ['email', 'email'],
]

/**
 * Reads the questions of a real form the way a lead from it will be read:
 * what every answer to question 1 becomes, and which details would get lost.
 */
export function rehearseForm(questions: FormQuestion[]): { answers: Array<{ text: string; becomes: Segment | 'closed' | null }>; missing: string[] } {
  const read = (choose?: { key: string; value: string }) => parseMetaLead({
    id: '0', field_data: questions.map((q) => ({ name: q.key, values: [choose?.key === q.key ? choose.value : SAMPLE[q.type ?? ''] ?? '28013'] })),
  })
  const first = questions.find((q) => q.options?.length && read({ key: q.key, value: 'x' }).businessType === 'x')
  const answers = (first?.options ?? []).map((o) => {
    // Meta may send either of the two, so both have to mean the same.
    const [a, b] = [o.value ?? o.key ?? '', o.key ?? o.value ?? ''].map((value) => {
      const p = read({ key: first!.key, value })
      return p.notALead ? 'closed' as const : p.segment
    })
    return { text: o.value ?? o.key ?? '', becomes: a === b ? a : null }
  })
  const all = read()
  return { answers, missing: NEEDED.filter(([k]) => !all[k]).map(([, label]) => label) }
}
