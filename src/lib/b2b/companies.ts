import { cleanEmail } from '@/lib/email/text'
import { isValidPhone, sanitizePhone } from '@/lib/phone'
import type { Segment } from './facts'

/**
 * The B2B companies as Shopify has them. They are read when somebody looks and
 * never copied here: a company approved a moment ago is on the list by itself.
 */

export type Company = {
  /** The number in Shopify, without the gid around it. */
  id: string
  name: string
  since: string
  person: string | null
  customer_id: string | null
  email: string | null
  phone: string | null
  /** They agreed to offers by email, in the shop. */
  email_offers: boolean
  city: string | null
  province: string | null
  segment: Segment | null
  /** A person gave them permission to order at wholesale prices. */
  can_order: boolean
  orders: number
  spent: number
  currency: string
  /** Null with orders > 0: Shopify shows an app the orders of the last 60 days only. */
  last_order_at: string | null
}

export type CompanyOrder = {
  id: string
  number: string
  at: string
  total: number
  currency: string
  /** As Shopify calls it: PAID, PENDING, REFUNDED… Null for one we only have in our own list. */
  payment: string | null
  shipping: string | null
  cancelled: boolean
  items: Array<{ title: string; quantity: number; total: number | null }>
  more_items: boolean
  tracking: Array<{ number: string | null; url: string | null }>
}

const PERSON = 'customer { id displayName tags defaultPhoneNumber { phoneNumber } defaultEmailAddress { emailAddress marketingState } }'
const BASICS = 'id name createdAt ordersCount { count } totalSpent { amount currencyCode }'

export const COMPANIES_QUERY = `query Companies($after: String) {
  companies(first: 100, after: $after, sortKey: CREATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes { ${BASICS}
      mainContact { ${PERSON} }
      locations(first: 3) { nodes { phone shippingAddress { city province phone } roleAssignments(first: 1) { nodes { id } } } }
      orders(first: 1, sortKey: CREATED_AT, reverse: true) { nodes { createdAt } }
    }
  }
}`

export const COMPANY_QUERY = `query Company($id: ID!) {
  company(id: $id) { ${BASICS}
    mainContact { ${PERSON} }
    locations(first: 5) { nodes { phone taxSettings { taxRegistrationId } shippingAddress { address1 address2 city province zip phone } roleAssignments(first: 1) { nodes { id } } } }
    orders(first: 20, sortKey: CREATED_AT, reverse: true) { nodes {
      id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      lineItems(first: 20) { pageInfo { hasNextPage } nodes { title variantTitle currentQuantity discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } } }
      fulfillments(first: 5) { trackingInfo(first: 3) { number url } }
    } }
  }
}`

const numberOf = (gid: string) => gid.split('/').pop()!
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** Numbers of the shop forms are typed by hand. One without a country code is Spanish. */
export function shopPhone(...found: Array<string | null | undefined>): string | null {
  for (const raw of found) {
    const digits = sanitizePhone(raw).replace(/^00/, '')
    const whole = /^[6-9]\d{8}$/.test(digits) ? `34${digits}` : digits
    if (whole.length >= 9 && isValidPhone(whole)) return whole
  }
  return null
}

export function toCompany(node: any): Company {
  const customer = node.mainContact?.customer
  const places: any[] = node.locations?.nodes ?? []
  const tags: string[] = customer?.tags ?? []
  const name = text(customer?.displayName)
  return {
    id: numberOf(node.id),
    name: text(node.name) ?? 'Without a name',
    since: node.createdAt,
    // Shopify puts the email here when there is no name.
    person: name && !name.includes('@') ? name : null,
    customer_id: customer?.id ?? null,
    email: cleanEmail(customer?.defaultEmailAddress?.emailAddress),
    phone: shopPhone(customer?.defaultPhoneNumber?.phoneNumber, ...places.flatMap((p) => [p.phone, p.shippingAddress?.phone])),
    email_offers: customer?.defaultEmailAddress?.marketingState === 'SUBSCRIBED',
    city: text(places[0]?.shippingAddress?.city),
    province: text(places[0]?.shippingAddress?.province),
    segment: (['SAL', 'TIE', 'DIS'] as const).find((s) => tags.some((t) => t.toUpperCase() === s)) ?? null,
    can_order: places.some((p) => p.roleAssignments?.nodes?.length > 0),
    orders: Number(node.ordersCount?.count ?? 0),
    spent: Number(node.totalSpent?.amount ?? 0),
    currency: node.totalSpent?.currencyCode ?? 'EUR',
    last_order_at: node.orders?.nodes?.[0]?.createdAt ?? null,
  }
}

export function toOrder(node: any): CompanyOrder {
  const money = node.currentTotalPriceSet?.shopMoney
  return {
    id: numberOf(node.id),
    number: node.name,
    at: node.createdAt,
    total: Number(money?.amount ?? 0),
    currency: money?.currencyCode ?? 'EUR',
    payment: node.displayFinancialStatus ?? null,
    shipping: node.displayFulfillmentStatus ?? null,
    cancelled: !!node.cancelledAt,
    items: (node.lineItems?.nodes ?? []).filter((i: any) => i.currentQuantity > 0).map((i: any) => {
      const price = i.discountedUnitPriceAfterAllDiscountsSet?.shopMoney?.amount
      return { title: [i.title, i.variantTitle].filter(Boolean).join(', '), quantity: i.currentQuantity, total: price == null ? null : Number(price) * i.currentQuantity }
    }),
    more_items: !!node.lineItems?.pageInfo?.hasNextPage,
    tracking: (node.fulfillments ?? []).flatMap((f: any) => f.trackingInfo ?? []).filter((t: any) => t.number || t.url)
      .map((t: any) => ({ number: text(t.number), url: /^https?:\/\//.test(t.url ?? '') ? t.url : null })),
  }
}

/** The free kit and older orders of a lead are in our own list; Shopify's version of an order wins. */
export function withOwnOrders(fromShopify: CompanyOrder[], own: any[]): CompanyOrder[] {
  const there = new Set(fromShopify.map((o) => o.id))
  return [
    ...fromShopify,
    ...own.filter((o) => !there.has(String(o.shopify_order_id))).map((o): CompanyOrder => ({
      id: String(o.shopify_order_id), number: o.order_number ?? 'Order', at: o.ordered_at, total: Number(o.total), currency: o.currency ?? 'EUR',
      payment: o.paid_at ? 'PAID' : null, shipping: o.shipped_at ? 'FULFILLED' : null, cancelled: !!o.cancelled_at,
      items: [], more_items: false, tracking: o.tracking_url ? [{ number: null, url: o.tracking_url }] : [],
    })),
  ].sort((a, b) => b.at.localeCompare(a.at))
}
