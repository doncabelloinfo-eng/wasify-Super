import type { Segment } from '@/lib/b2b/facts'
import { DEFAULT_OFFER, hostOf, type Offer } from '@/lib/b2b/offer'
import { normalize } from '@/lib/engines/types'
import { checkingQuestions } from './spoken'

/**
 * The last check before an AI answer can reach a client.
 *
 * The prompt asks; this enforces. Prices, percentages and links are compared
 * with what we really offer, so a mistake by the model becomes a retry or a
 * handoff — never a promise somebody has to honour.
 */

export type GuardInput = {
  text: string
  segment: Segment | null
  /** Amounts in euros that a tool returned while writing THIS answer. */
  toolAmounts: number[]
  /** Has the contact already been told they are talking to a virtual assistant? */
  introduced: boolean
  offer?: Offer
  /** Prices, quantities, addresses and tax numbers from a voice note that nobody has confirmed yet. */
  spoken?: string[]
}

const MAX_CHARS = 900

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\b(no|nunca) (se )?vend(emos|en|e)\b[^.!?]{0,40}\b(online|internet|marketplaces?|amazon|tik ?tok|miravia)\b/, 'dice que la marca no se vende online'],
  [/\bgaranti(a|zamos|zo|zado|zados)\b[^.!?]{0,40}\b(clientes?|ventas?|ingresos|beneficios?)\b/, 'garantiza clientes o ventas'],
  [/\bminimo\b[^.!?]{0,20}\b(3|tres) (unidades|uds|productos)\b/, 'pone un mínimo de 3 unidades'],
  [/25[. ]?000 clientes/, 'usa la cifra antigua de clientes'],
  [/\b(en exclusiva|exclusividad)\b[^.!?]{0,40}\b(garantizad|asegurad|tuya|para ti|confirmad)/, 'promete exclusividad'],
  [/\b(soy|somos) (una |un )?(persona|humano|humana|persona real)\b/, 'dice ser una persona'],
  [/\bno soy (un |una )?(bot|robot|ia|asistente virtual|inteligencia artificial)\b/, 'niega ser un asistente virtual'],
  [/\b(kit|pedido|cuenta)\b[^.!?]{0,30}\b(aprobad[oa]|confirmad[oa]) ?(!|\.|,|$)/, 'aprueba algo que decide una persona'],
]

const number = (raw: string) => {
  // 1.250,50 → 1250.5 · 12,34 → 12.34 · 70 → 70
  const s = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : /\.\d{3}$/.test(raw) ? raw.replace(/\./g, '') : raw
  return Number(s)
}

export function amountsIn(text: string): number[] {
  const out: number[] = []
  const n = String.raw`(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)`
  for (const m of text.matchAll(new RegExp(`${n}\\s*(?:€|euros?\\b|eur\\b)|€\\s*${n}`, 'gi'))) out.push(number(m[1] ?? m[2]))
  return out
}

export function percentagesIn(text: string): number[] {
  return [...text.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*(?:%|por ciento)/gi)].map((m) => number(m[1]))
}

/** Reasons this text may not be sent, in Spanish because the model reads them. */
export function checkReply(input: GuardInput): string[] {
  const { text, segment } = input
  const offer = input.offer ?? DEFAULT_OFFER
  const problems: string[] = []
  if (!text.trim()) return ['la respuesta está vacía']
  if (text.length > MAX_CHARS) problems.push(`es demasiado larga (${text.length} caracteres; máximo ${MAX_CHARS})`)

  const flat = normalize(text)
  for (const [pattern, why] of FORBIDDEN) if (pattern.test(flat)) problems.push(why)

  const offered = new Set<number>([offer.firstOrderDiscount, ...offer.ladder.map((l) => l.pct)])
  for (const m of flat.matchAll(/\b(\d{1,3}) ?%[^.!?]{0,30}\bprimer pedido\b/g)) {
    if (Number(m[1]) !== offer.firstOrderDiscount && !m[0].includes(`${offer.firstOrderDiscount}%`)) problems.push(`da un ${m[1]}% en el primer pedido`)
  }
  for (const pct of percentagesIn(text)) {
    if (segment === 'DIS') problems.push(`menciona un ${pct}% a un distribuidor; sus condiciones las da una persona`)
    else if (!offered.has(pct)) problems.push(`el ${pct}% no existe en la oferta`)
  }

  // A price they said out loud may be repeated in one place only: the question whether it is right.
  const spoken = input.spoken ?? []
  const checking = spoken.length ? checkingQuestions(text, spoken) : []
  if (spoken.length && !checking.length) problems.push(`en la nota de voz ha dicho "${spoken.join('", "')}" y puede estar mal transcrito; repítelo y pregunta si es correcto`)
  const heard = spoken.flatMap(amountsIn)
  const rest = checking.reduce((t, q) => t.replace(q, ' '), text)
  const amounts = [...amountsIn(rest), ...checking.flatMap(amountsIn).filter((a) => !heard.includes(a))]

  const known = [offer.kitMaxValue, offer.freeShippingFrom, 0, ...input.toolAmounts]
  for (const amount of amounts) {
    if (!known.some((k) => Math.abs(k - amount) < 0.005)) {
      problems.push(`el importe ${amount} € no viene de search_products ni de la oferta`)
    }
  }

  const ours = [offer.site, offer.accountUrl, offer.mapUrl].filter(Boolean).map(hostOf)
  for (const m of text.matchAll(/(?:https?:\/\/|www\.)([^\s/),]+)/gi)) {
    const host = m[1].toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    if (!ours.includes(host)) problems.push(`el enlace a ${host} no está permitido`)
  }

  if (!input.introduced && !/asistente virtual|virtual assistant/i.test(text)) {
    problems.push(`es el primer mensaje del chat y no dice que eres el asistente virtual de ${offer.brand}`)
  }
  return [...new Set(problems)]
}
