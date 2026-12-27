import { spanishTaxId } from '@/lib/spain'
import { normalize } from '@/lib/engines/types'
import type { HistoryMessage } from './prompt'

/**
 * What somebody said in a voice note was written down by a machine, and a
 * machine mishears figures. Prices, addresses, tax numbers and quantities
 * count only after we repeated them and the contact answered, or when they
 * stand in writing somewhere.
 */

const flat = (v: string) => normalize(v).replace(/[^a-z0-9ñ]+/g, ' ')
const GENERIC = new Set(['calle', 'avenida', 'avda', 'plaza', 'paseo', 'carretera', 'camino', 'ronda', 'local', 'bajo', 'numero', 'para', 'espana'])

/** The parts that have to be right: every figure, and the longer words in front of the first one, like a street. */
function parts(value: string): string[] {
  const words = flat(value).split(' ').filter(Boolean)
  const first = words.findIndex((w) => /\d/.test(w))
  const names = (first < 0 ? words : words.slice(0, first)).filter((w) => w.length > 3 && !GENERIC.has(w))
  return [...names, ...words.filter((w) => /\d/.test(w))]
}

const said = (m: HistoryMessage) => m.sender_type === 'customer' && !!m.voice?.text

/** True: this value rests on a voice note alone. `messages` in the order they were written. */
export function unconfirmed(value: string, messages: HistoryMessage[], known: Array<string | null | undefined> = []): boolean {
  const first = messages.findIndex(said)
  if (first < 0) return false
  // Meta stamps whole seconds, so a quick "sí" can carry a time from just before our question.
  const second = (m: HistoryMessage) => Math.floor(new Date(m.created_at).getTime() / 1000)
  const lastAnswer = Math.max(...messages.filter((m) => m.sender_type === 'customer').map(second))
  const sure = messages.filter((m, i) =>
    m.sender_type === 'customer' ? !m.voice?.text : i > first && second(m) <= lastAnswer && !!m.content?.includes('?')
  ).map((m) => m.content ?? '')
  const text = ` ${flat([...known.filter(Boolean), ...sure].join(' '))} `
  // "B-1234.5678" and "B12345678" are the same number.
  const joined = text.replace(/ /g, '')
  return !parts(value).every((p) => text.includes(` ${p} `) || (p.length > 6 && joined.includes(p)))
}

const NUMBER = '(?:\\d+(?:[.,]\\d+)?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|treinta|cuarenta|cincuenta|cien|docenas?)'
const FACTS: RegExp[] = [
  // prices
  new RegExp(`\\b${NUMBER} ?(?:€|euros?\\b)`, 'g'),
  // quantities
  new RegExp(`\\b${NUMBER} (?:unidades|unidad|uds?|botes?|cajas?|botellas?|piezas?|paquetes?|litros?)\\b`, 'g'),
  // addresses
  /\b(?:calle|avenida|avda|plaza|paseo|carretera|poligono|travesia|ronda|camino|c\/) [^.!?]{0,40}?\d+/g,
  /\b\d{5}\b/g,
]

/** The prices, quantities, addresses and tax numbers in what was said, as they were said. */
export function factsIn(spoken: string): string[] {
  const text = normalize(spoken)
  const found = FACTS.flatMap((re) => [...text.matchAll(re)].map((m) => m[0]))
  const taxId = [...spoken.matchAll(/\b[A-Z]?[ -]?\d[\d .-]{6,10}[ -]?[A-Z]?\b/gi)].map((m) => m[0]).find((v) => spanishTaxId(v))
  return [...new Set([...found, ...(taxId ? [normalize(taxId)] : [])])]
}

/** What the contact just said that nobody has confirmed yet. */
export function openFacts(messages: HistoryMessage[], fresh: HistoryMessage[], known: Array<string | null | undefined> = []): string[] {
  return fresh.filter(said).flatMap((m) => factsIn(m.voice!.text!)).filter((f) => unconfirmed(f, messages, known))
}

const ASKS = /\b(me confirmas|me lo confirmas|confirmame|puedes confirmar|confirmar|correct[oa]s?|es asi|esta bien|verdad|cierto)\b/

/** The questions in an answer that check something: with the word for it, or by naming a figure that was heard. */
export function checkingQuestions(reply: string, facts: string[]): string[] {
  const figures = facts.flatMap(parts)
  return (reply.match(/[^.!?¿\n]*(?:\.\d+[^.!?¿\n]*)*\?/g) ?? []).filter((q) => {
    const words = ` ${flat(q)} `
    return ASKS.test(normalize(q)) || figures.some((f) => words.includes(` ${f} `))
  })
}
