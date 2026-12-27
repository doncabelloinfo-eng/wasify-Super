import type { Offer } from '@/lib/b2b/offer'

/**
 * The blanks a message can have. People write {{first_name}}; Meta only knows
 * {{1}}, {{2}}…, so a template keeps the names next to its text, in order.
 */

export type VarKey =
  | 'first_name' | 'business_name' | 'tracking_link' | 'postal_code' | 'brand' | 'account_link' | 'map_link'
  | 'first_order_discount' | 'kit_items' | 'kit_value' | 'free_shipping_from'

export const VARS: Record<VarKey, { label: string; sample: string; offer?: boolean }> = {
  first_name: { label: 'First name', sample: 'María' },
  business_name: { label: 'Business name', sample: 'Peluquería María' },
  tracking_link: { label: 'Tracking link', sample: 'https://www.correos.es/seguimiento' },
  postal_code: { label: 'Postal code', sample: '28001' },
  // These follow Settings > Offer, so a text with them stays right when the offer changes.
  brand: { label: 'Your business name', sample: 'Mi marca', offer: true },
  account_link: { label: 'Wholesale account page', sample: 'https://example.com/account', offer: true },
  map_link: { label: 'Map page', sample: 'https://example.com/map', offer: true },
  first_order_discount: { label: 'First order discount', sample: '60', offer: true },
  kit_items: { label: 'Products in the kit', sample: '5', offer: true },
  kit_value: { label: 'Value of the kit', sample: '70', offer: true },
  free_shipping_from: { label: 'Free shipping from', sample: '120', offer: true },
}
export const VAR_KEYS = Object.keys(VARS) as VarKey[]
export const isVar = (v: unknown): v is VarKey => typeof v === 'string' && v in VARS
export const varsOf = (v: unknown): VarKey[] => (Array.isArray(v) ? v.filter(isVar) : [])

type LeadBits = { business_name?: string | null; tracking_url?: string | null; postal_code?: string | null } | null | undefined
export type Values = Record<VarKey, string>

/** Meta refuses an empty value, so what a person did not tell us has a word instead. */
export function valuesFor(lead: LeadBits, contactName: string | null | undefined, offer: Offer): Values {
  const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const first = clean(contactName).split(' ')[0]
  return {
    first_name: first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : 'buenas',
    business_name: clean(lead?.business_name) || 'tu negocio',
    tracking_link: (lead?.tracking_url ?? '').trim(),
    postal_code: clean(lead?.postal_code) || 'tu zona',
    brand: offer.brand, account_link: offer.accountUrl || `https://${offer.site}`, map_link: offer.mapUrl || `https://${offer.site}`,
    first_order_discount: String(offer.firstOrderDiscount), kit_items: String(offer.kitItems),
    kit_value: String(offer.kitMaxValue), free_shipping_from: String(offer.freeShippingFrom),
  }
}

/** "Hola {{first_name}}" → "Hola María" */
export const fillNamed = (text: string, values: Values) =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k) => (isVar(k) ? values[k] : all))

/** "Hola {{1}}" → "Hola María" */
export const fillNumbered = (text: string, params: string[]) => text.replace(/\{\{(\d+)\}\}/g, (_all, n) => params[Number(n) - 1] ?? '')

/** What a person wrote, as Meta wants it. Every blank gets a number of its own. */
export function toNumbered(text: string): { body: string; vars: VarKey[]; unknown: string[] } {
  const vars: VarKey[] = []
  const unknown: string[] = []
  const body = text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (all, k) => {
    if (!isVar(k)) {
      unknown.push(k)
      return all
    }
    vars.push(k)
    return `{{${vars.length}}}`
  })
  return { body, vars, unknown }
}

/** And back again, for the editor. A number nobody named stays a number. */
export const toNamed = (body: string, vars: string[]) => body.replace(/\{\{(\d+)\}\}/g, (all, n) => (isVar(vars[Number(n) - 1]) ? `{{${vars[Number(n) - 1]}}}` : all))

export const countNumbers = (text: string) => Math.max(0, ...[...(text ?? '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))
