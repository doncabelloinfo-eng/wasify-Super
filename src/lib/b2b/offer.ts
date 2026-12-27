import type { Segment } from './facts'

/**
 * What the business sells and gives away: the free kit, the discounts, its
 * links and its name. Edited in Settings > Offer and kept in b2b_config.offer.
 *
 * The values here are only the starting point of a new installation. Nothing
 * may read them directly while it works for an account: use offerOf(config).
 * This repository is public, so wholesale prices never belong in this file.
 */

export type KitRule = 'without_order' | 'with_first_order' | 'none'

export const KIT_RULE_LABEL: Record<KitRule, string> = {
  without_order: 'Free, without an order',
  with_first_order: 'Free, inside the first order',
  none: 'No free kit',
}

export type Offer = {
  /** The name customers know, as it is written in messages. */
  brand: string
  /** One line about it, for the AI. In the language of the customers. */
  about: string
  /** The only website the AI may link to. */
  site: string
  accountUrl: string
  mapUrl: string
  /** Facts the AI may tell about the brand. Empty: it tells none. */
  claims: string
  kit: Record<Segment, KitRule>
  kitItems: number
  kitMaxValue: number
  firstOrderDiscount: number
  /** units → discount against the retail price, VAT included */
  ladder: Array<{ units: string; pct: number }>
  ladderNote: string
  freeShippingFrom: number
  /** The last lines of every automatic email. */
  emailClosing: string
  /** What the team reads. The AI explains chats and messages to them in it. */
  teamLanguage: string
}

export const DEFAULT_OFFER: Offer = {
  brand: 'Don Cabello',
  about: 'marca española de cosmética capilar profesional',
  site: 'doncabellopro.com',
  accountUrl: 'https://doncabellopro.com/pages/cuenta-mayorista',
  mapUrl: 'https://doncabellopro.com/pages/donde-comprar',
  claims: 'más de 60.000 clientes en Europa (web, marketplaces y puntos de venta) y más de 15.000 unidades vendidas solo en TikTok Shop. Sí, también se vende online, en la web y en marketplaces: si preguntan, dilo con naturalidad',
  kit: { SAL: 'without_order', TIE: 'with_first_order', DIS: 'none' },
  kitItems: 5,
  kitMaxValue: 70,
  firstOrderDiscount: 60,
  ladder: [
    { units: '1–2', pct: 10 },
    { units: '3', pct: 20 },
    { units: '6', pct: 30 },
    { units: '12', pct: 35 },
    { units: '24', pct: 40 },
  ],
  ladderNote: 'Decolorante Profesional: 1 unidad −10%, 60 unidades −40%',
  freeShippingFrom: 120,
  emailClosing: 'Puedes responder directamente a este email.\n\nEquipo Don Cabello',
  teamLanguage: 'Roman Urdu',
}

const SEGMENTS: Segment[] = ['SAL', 'TIE', 'DIS']
const isRule = (v: unknown): v is KitRule => typeof v === 'string' && v in KIT_RULE_LABEL

/** The saved offer, with the starting values wherever nothing was saved. */
export function offerOf(config: { offer?: unknown } | null | undefined): Offer {
  const saved = (config?.offer && typeof config.offer === 'object' ? config.offer : {}) as Partial<Offer>
  const kit = { ...DEFAULT_OFFER.kit }
  for (const s of SEGMENTS) if (isRule(saved.kit?.[s])) kit[s] = saved.kit![s]
  return { ...DEFAULT_OFFER, ...saved, kit }
}

/** How this business gets the kit. Null while nobody knows what kind it is. */
export const kitRule = (offer: Offer, segment: Segment | null | undefined): KitRule | null => (segment ? offer.kit[segment] : null)

export const hostOf = (site: string) => site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')

/** Check what somebody typed on the settings screen. Throws the reason in plain words. */
export function readOffer(input: any): Offer {
  const text = (k: keyof Offer, label: string, max: number, required = true) => {
    const v = String(input?.[k] ?? '').replace(/\s+/g, ' ').trim()
    if (required && !v) throw new Error(`${label} is empty`)
    if (v.length > max) throw new Error(`${label} is too long (${max} characters at most)`)
    return v
  }
  const amount = (k: keyof Offer, label: string, max: number, whole = false) => {
    const v = Number(input?.[k])
    if (input?.[k] === '' || input?.[k] == null || !Number.isFinite(v) || v < 0 || v > max || (whole && !Number.isInteger(v))) {
      throw new Error(`${label} must be a ${whole ? 'whole ' : ''}number from 0 to ${max}`)
    }
    return v
  }
  const site = hostOf(text('site', 'Website', 100))
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site)) throw new Error('Website: write it like shop.com')
  const link = (k: 'accountUrl' | 'mapUrl', label: string) => {
    const v = text(k, label, 300, false)
    if (!v) return ''
    if (!/^https:\/\/\S+$/.test(v)) throw new Error(`${label} must start with https://`)
    return v
  }

  const kit = {} as Offer['kit']
  for (const s of SEGMENTS) {
    if (!isRule(input?.kit?.[s])) throw new Error('Choose how each type of business gets the kit')
    kit[s] = input.kit[s]
  }
  const ladder = (Array.isArray(input?.ladder) ? input.ladder : [])
    .map((l: any) => ({ units: String(l?.units ?? '').trim(), pct: Number(l?.pct) }))
    .filter((l: any) => l.units || l.pct)
  if (ladder.length > 12) throw new Error('At most 12 discount steps')
  for (const l of ladder) {
    if (!l.units || l.units.length > 20) throw new Error('Every discount step needs its number of units')
    if (!Number.isFinite(l.pct) || l.pct <= 0 || l.pct > 100) throw new Error(`The discount for ${l.units} units must be from 1 to 100`)
  }

  return {
    brand: text('brand', 'Business name', 60), about: text('about', 'What it is', 200), site,
    accountUrl: link('accountUrl', 'Wholesale account page'), mapUrl: link('mapUrl', 'Map page'),
    claims: text('claims', 'Facts about the brand', 600, false), kit,
    kitItems: amount('kitItems', 'Products in the kit', 50, true), kitMaxValue: amount('kitMaxValue', 'Value of the kit', 10_000),
    firstOrderDiscount: amount('firstOrderDiscount', 'First order discount', 100), ladder,
    ladderNote: text('ladderNote', 'Exceptions', 300, false), freeShippingFrom: amount('freeShippingFrom', 'Free shipping from', 100_000),
    emailClosing: String(input?.emailClosing ?? '').replace(/\r/g, '').trim().slice(0, 600),
    teamLanguage: text('teamLanguage', 'Language of the team', 60),
  }
}

/**
 * Numbers in a message text that the offer no longer says. The texts are
 * approved by Meta word for word, so they cannot follow the settings by
 * themselves: whoever changes the offer has to be told which ones are behind.
 */
export function textConflicts(text: string, offer: Offer): string[] {
  const out: string[] = []
  const known = [offer.firstOrderDiscount, ...offer.ladder.map((l) => l.pct)]
  for (const m of text.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g)) {
    if (!known.includes(Number(m[1].replace(',', '.')))) out.push(`${m[1]}%`)
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+(?:productos|products)\b/gi)) {
    if (Number(m[1]) !== offer.kitItems) out.push(m[0])
  }
  return [...new Set(out)]
}
