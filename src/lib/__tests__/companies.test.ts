import { describe, expect, it } from 'vitest'
import { shopPhone, toCompany, toOrder, withOwnOrders } from '@/lib/b2b/companies'

const node = {
  id: 'gid://shopify/Company/77', name: 'Peluquería Prueba ', createdAt: '2026-09-14T18:44:45Z',
  ordersCount: { count: 2 }, totalSpent: { amount: '122.94', currencyCode: 'EUR' },
  mainContact: { customer: { id: 'gid://shopify/Customer/5', displayName: 'Ana Prueba', tags: ['B2b', 'sal'], defaultPhoneNumber: null, defaultEmailAddress: { emailAddress: 'Ana@Example.com', marketingState: 'SUBSCRIBED' } } },
  locations: { nodes: [{ phone: null, shippingAddress: { city: 'Vigo ', province: 'Pontevedra', phone: '+34600123456' }, roleAssignments: { nodes: [{ id: 'r' }] } }] },
  orders: { nodes: [{ createdAt: '2026-11-22T16:53:52Z' }] },
}

describe('B2B companies from Shopify', () => {
  it('reads who they are, whether they can order and what they spent', () => {
    expect(toCompany(node)).toEqual({
      id: '77', name: 'Peluquería Prueba', since: '2026-09-14T18:44:45Z', person: 'Ana Prueba', customer_id: 'gid://shopify/Customer/5',
      email: 'ana@example.com', phone: '34600123456', email_offers: true, city: 'Vigo', province: 'Pontevedra', segment: 'SAL',
      can_order: true, orders: 2, spent: 122.94, currency: 'EUR', last_order_at: '2026-11-22T16:53:52Z',
    })
  })
  it('copes with a company that has nothing yet', () => {
    const c = toCompany({ id: 'gid://shopify/Company/1', name: '', createdAt: 'x', mainContact: null, locations: { nodes: [] }, orders: { nodes: [] } })
    expect(c).toMatchObject({ name: 'Without a name', person: null, email: null, phone: null, can_order: false, orders: 0, spent: 0, last_order_at: null })
  })
  it('an email in place of a name is not a name', () => {
    expect(toCompany({ ...node, mainContact: { customer: { displayName: 'ana@example.com' } } }).person).toBeNull()
  })
  it('a number without a country code is Spanish; something too short is no number', () => {
    expect(shopPhone('600 123 456')).toBe('34600123456')
    expect(shopPhone('0034 600 123 456')).toBe('34600123456')
    expect(shopPhone(null, '12345', '+44 7400 123456')).toBe('447400123456')
    expect(shopPhone(undefined, '')).toBeNull()
  })
  it('reads an order with its products and parcels, without what was taken out of it', () => {
    const o = toOrder({
      id: 'gid://shopify/Order/9', name: '#1009', createdAt: 't', cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED',
      currentTotalPriceSet: { shopMoney: { amount: '22.5', currencyCode: 'EUR' } },
      lineItems: { pageInfo: { hasNextPage: false }, nodes: [
        { title: 'Champú', variantTitle: '400 ml', currentQuantity: 2, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: '11.25' } } },
        { title: 'Quitado', variantTitle: null, currentQuantity: 0, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: '5' } } },
      ] },
      fulfillments: [{ trackingInfo: [{ number: 'PK1', url: 'javascript:alert(1)' }] }, { trackingInfo: [{ number: 'PK2', url: 'https://www.correos.es/x' }] }],
    })
    expect(o).toMatchObject({ id: '9', total: 22.5, items: [{ title: 'Champú, 400 ml', quantity: 2, total: 22.5 }] })
    expect(o.tracking).toEqual([{ number: 'PK1', url: null }, { number: 'PK2', url: 'https://www.correos.es/x' }])
  })
  it('adds our own list without saying anything twice, newest first', () => {
    const shop = [toOrder({ id: 'gid://shopify/Order/9', name: '#9', createdAt: '2026-11-02T00:00:00Z' })]
    const own = [
      { shopify_order_id: '9', order_number: '#9', total: '5', ordered_at: '2026-11-02T00:00:00Z' },
      { shopify_order_id: '12', order_number: '#12', total: '0', ordered_at: '2026-12-01T00:00:00Z', shipped_at: 'x', tracking_url: 'https://t.example/1' },
    ]
    expect(withOwnOrders(shop, own).map((o) => o.number)).toEqual(['#12', '#9'])
  })
})
