import { beforeEach, describe, expect, it, vi } from 'vitest'

/** A store with memory, as small as these tests allow. */
const store: any = {}
const fresh = () => Object.assign(store, { customers: [], companies: [], calls: [], refuseAddress: false, down: false, autoOpen: false, notes: [] })
const none = { userErrors: [] }
const company = (c: any) => ({
  id: c.id, name: c.name, note: c.note ?? null, externalId: c.externalId ?? null, defaultRole: { id: 'role' },
  contacts: { nodes: c.contacts }, mainContact: c.main ? { id: c.main } : null,
  locations: { nodes: [{ id: `${c.id}-place`, name: c.name, shippingAddress: c.address ?? null, taxSettings: { taxRegistrationId: c.nif ?? null }, roleAssignments: { nodes: c.roles } }] },
})
const person = (c: any) => ({
  id: c.id, firstName: c.firstName ?? null, lastName: c.lastName ?? null, tags: c.tags ?? [], numberOfOrders: c.orders ?? '0', defaultAddress: c.addresses?.[0] ?? null,
  defaultEmailAddress: c.email ? { emailAddress: c.email } : null, defaultPhoneNumber: c.phone ? { phoneNumber: c.phone } : null,
  companyContactProfiles: store.companies.filter((x: any) => x.contacts.some((k: any) => k.customer.id === c.id)).map((x: any) => ({ id: 'p', company: company(x) })),
})

vi.mock('@/lib/shopify/admin', () => ({
  getShopifyConfig: async () => ({ store_domain: 'test.myshopify.com', token: 't' }),
  adminGraphql: async (_shop: string, _token: string, q: string, v: any) => {
    store.calls.push(q.match(/\{ (\w+)\(/)?.[1] ?? q)
    if (store.down) return { ok: false, error: 'Shopify is down' }
    const data = (o: any) => ({ ok: true, data: o })
    const customer = (id: string) => store.customers.find((c: any) => c.id === id)
    const at = (id: string) => store.companies.find((c: any) => c.id === id || `${c.id}-place` === id)
    if (q.includes('customers(first')) return data({ customers: { nodes: store.customers.filter((c: any) => v.q.includes(c.email ?? '-') || v.q.includes(c.phone ?? '-')).map(person) } })
    if (q.includes('{ customer(id')) return data({ customer: customer(v.id) ? person(customer(v.id)) : null })
    if (q.includes('customerCreate')) {
      if (v.input.phone && store.customers.some((c: any) => c.phone === v.input.phone)) return data({ customerCreate: { customer: null, userErrors: [{ message: 'Phone has already been taken' }] } })
      store.customers.push({ id: `c${store.customers.length + 1}`, ...v.input })
      return data({ customerCreate: { customer: person(store.customers.at(-1)), ...none } })
    }
    if (q.includes('customerUpdate')) { Object.assign(customer(v.input.id), v.input); return data({ customerUpdate: { customer: person(customer(v.input.id)), ...none } }) }
    if (q.includes('tagsAdd')) { const c = customer(v.id); c.tags = [...(c.tags ?? []), ...v.tags]; return data({ tagsAdd: none }) }
    if (q.includes('tagsRemove')) { const c = customer(v.id); c.tags = c.tags.filter((t: string) => !v.tags.includes(t)); return data({ tagsRemove: none }) }
    if (q.includes('metafieldsSet')) return data({ metafieldsSet: none })
    if (q.includes('customerAddressCreate')) {
      if (store.refuseAddress) return data({ customerAddressCreate: { address: null, userErrors: [{ message: 'Zip is not valid' }] } })
      const c = customer(v.customerId); (c.addresses ??= []).push({ id: `a${c.addresses.length + 1}`, ...v.address })
      return data({ customerAddressCreate: { address: { id: c.addresses.at(-1).id }, ...none } })
    }
    if (q.includes('customerAddressUpdate')) { const a = customer(v.customerId).addresses.find((x: any) => x.id === v.addressId); Object.assign(a, v.address); return data({ customerAddressUpdate: { address: { id: a.id }, ...none } }) }
    if (q.includes('companyCreate')) {
      if (store.companies.some((c: any) => c.externalId === v.input.company.externalId)) return data({ companyCreate: { company: null, userErrors: [{ message: 'taken', code: 'TAKEN' }] } })
      store.companies.push({ id: `co${store.companies.length + 1}`, ...v.input.company, contacts: [], roles: [] })
      return data({ companyCreate: { company: { id: store.companies.at(-1).id }, ...none } })
    }
    if (q.includes('companies(first')) return data({ companies: { nodes: store.companies.filter((c: any) => v.q.includes(c.externalId)).map(company) } })
    if (q.includes('companyAssignCustomerAsContact')) { at(v.companyId).contacts.push({ id: 'k1', customer: { id: v.customerId } }); return data({ companyAssignCustomerAsContact: { companyContact: { id: 'k1' }, ...none } }) }
    if (q.includes('companyAssignMainContact')) { at(v.companyId).main = v.companyContactId; return data({ companyAssignMainContact: { company: { id: v.companyId }, ...none } }) }
    if (q.includes('companyLocationAssignAddress')) { at(v.locationId).address = v.address; return data({ companyLocationAssignAddress: { addresses: [], ...none } }) }
    if (q.includes('companyLocationTaxSettingsUpdate')) { at(v.id).nif = v.nif; return data({ companyLocationTaxSettingsUpdate: { companyLocation: {}, ...none } }) }
    if (q.includes('companyLocationUpdate')) return data({ companyLocationUpdate: { companyLocation: {}, ...none } })
    if (q.includes('companyContactAssignRole')) { at(v.place).roles.push({ id: 'r1' }); return data({ companyContactAssignRole: { companyContactRoleAssignment: { id: 'r1' }, ...none } }) }
    if (q.includes('companyUpdate')) { Object.assign(at(v.id), v.input); return data({ companyUpdate: { company: {}, ...none } }) }
    if (q.includes('company(id')) return data({ company: at(v.id) ? company(at(v.id)) : null })
    throw new Error(`not expected: ${q}`)
  },
}))
vi.mock('@/lib/contacts', () => ({ logActivity: async () => {}, notify: async (_d: any, _u: string, _k: string, text: string) => { store.notes.push(text) } }))
vi.mock('@/lib/b2b/config', () => ({ getB2bConfig: async () => ({ account_auto_open: store.autoOpen }) }))
vi.mock('@/lib/b2b/stages', () => ({ accountApproved: async (_d: any, _u: string, lead: any) => { lead.account_active_at ??= 'now'; return true } }))

import { openAccount, syncLead } from '@/lib/b2b/shopify'
import { provinceCode, spanishTaxId } from '@/lib/spain'

const contact: any = {}
const db = {
  from: (table: string) => {
    const q: any = {}
    for (const m of ['select', 'eq', 'neq', 'not', 'ilike', 'limit', 'update']) q[m] = () => q
    q.maybeSingle = async () => ({ data: table === 'contacts' ? contact : null, error: null })
    q.then = (ok: any) => Promise.resolve({ data: null, error: null }).then(ok)
    return q
  },
}
const lead = (more: any = {}): any => ({ id: 'l1', user_id: 'u1', contact_id: 'p1', business_name: 'Salón Ana', segment: 'SAL', postal_code: '28013', ...more })

beforeEach(() => { fresh(); Object.assign(contact, { name: 'Ana Ruiz', email: 'ana@salon.test', phone: '34600000001', chat_summary: null }) })

describe('a lead in Shopify', () => {
  it('becomes a customer and a company, and nobody may order yet', async () => {
    const l = lead({ address: 'Calle Mayor 1', city: 'Madrid', tax_id: 'b-12345674' })
    expect(await syncLead(db, l)).toMatchObject({ ok: true, companyId: 'co1' })
    expect(store.customers[0]).toMatchObject({ firstName: 'Ana', lastName: 'Ruiz', email: 'ana@salon.test', phone: '+34600000001', tags: ['b2b', 'SAL'] })
    expect(store.customers[0].addresses).toMatchObject([{ address1: 'Calle Mayor 1', city: 'Madrid', zip: '28013', provinceCode: 'M', countryCode: 'ES' }])
    expect(store.companies[0]).toMatchObject({ externalId: 'lead-l1', main: 'k1', nif: 'B12345674', roles: [], address: { address1: 'Calle Mayor 1', zoneCode: 'M' } })
    expect(store.calls).not.toContain('companyContactAssignRole')
  })

  it('details that come later change what is there instead of adding a second one', async () => {
    const l = lead()
    await syncLead(db, l)
    Object.assign(l, { address: 'Calle Luna 9', city: 'Getafe', postal_code: '28901', segment: 'TIE' })
    await syncLead(db, l)
    expect(store.customers).toHaveLength(1)
    expect(store.companies).toHaveLength(1)
    expect(store.customers[0].addresses).toHaveLength(1)
    expect(store.customers[0]).toMatchObject({ tags: ['b2b', 'TIE'], addresses: [{ address1: 'Calle Luna 9', zip: '28901' }] })
    expect(store.companies[0].address).toMatchObject({ address1: 'Calle Luna 9', city: 'Getafe' })
  })

  it('without an email there is a customer and no company', async () => {
    contact.email = null
    expect(await syncLead(db, lead())).toMatchObject({ ok: true, companyId: null })
    expect(store.customers).toHaveLength(1)
    expect(store.companies).toHaveLength(0)
  })

  it('a phone number that belongs to somebody else does not cost us the customer', async () => {
    store.customers.push({ id: 'old', email: 'otra@test.es', phone: '+34600000001' })
    expect((await syncLead(db, lead())).ok).toBe(true)
    expect(store.customers).toHaveLength(2)
    expect(store.customers[1].phone).toBeUndefined()
  })

  it('a client who bought before keeps their email, name and company', async () => {
    store.customers.push({ id: 'old', firstName: 'Ana', email: 'vieja@salon.test', phone: '+34600000001', orders: '3' })
    store.companies.push({ id: 'theirs', name: 'Ana SL', note: 'Ours', address: { address1: 'Suya 1' }, nif: 'B00000000', contacts: [{ id: 'k9', customer: { id: 'old' } }], main: 'k9', roles: [] })
    const l = lead({ shopify_customer_id: 'old', address: 'Otra 2', tax_id: 'B12345674' })
    expect(await syncLead(db, l)).toMatchObject({ ok: true, companyId: 'theirs', existing: true })
    expect(store.customers[0].email).toBe('vieja@salon.test')
    expect(store.companies).toHaveLength(1)
    expect(store.companies[0]).toMatchObject({ name: 'Ana SL', note: 'Ours', nif: 'B00000000', address: { address1: 'Suya 1' } })
  })

  it('an address Shopify refuses is reported, the rest is saved', async () => {
    store.refuseAddress = true
    const res: any = await syncLead(db, lead({ address: 'X' }))
    expect(res.ok).toBe(true)
    expect(res.warning).toMatch(/Zip is not valid/)
    expect(store.notes.join()).toMatch(/Zip is not valid/)
  })

  it('Shopify down: tried again later, not given up', async () => {
    store.down = true
    expect(await syncLead(db, lead())).toMatchObject({ ok: false, final: false })
  })

  it('test leads never reach the store', async () => {
    expect((await syncLead(db, lead({ is_test: true }))).ok).toBe(false)
    expect(store.calls).toHaveLength(0)
  })
})

describe('permission to order', () => {
  it('is given by one press, and only once', async () => {
    const l = lead()
    await syncLead(db, l)
    expect(await openAccount(db, l)).toEqual({ ok: true })
    expect(await openAccount(db, l)).toEqual({ ok: true })
    expect(store.companies[0].roles).toHaveLength(1)
    expect(store.companies[0].note).toMatch(/The account is open/)
  })

  it('needs a company first', async () => {
    expect((await openAccount(db, lead())).ok).toBe(false)
  })

  it('opens by itself only when that is switched on, and never for a distributor', async () => {
    store.autoOpen = true
    await syncLead(db, lead())
    expect(store.companies[0].roles).toHaveLength(1)
    contact.email = 'dis@test.es'; contact.phone = '34600000002'
    await syncLead(db, lead({ id: 'l2', segment: 'DIS' }))
    expect(store.companies[1].roles).toHaveLength(0)
  })
})

describe('Spain', () => {
  it('knows the province from the postal code', () => {
    expect(['28013', '08001', '01001', '52001', '35001', '38001', '07001'].map(provinceCode)).toEqual(['M', 'B', 'VI', 'ML', 'GC', 'TF', 'PM'])
    expect(['99999', '00123', '2801', null].map(provinceCode)).toEqual([null, null, null, null])
  })
  it('checks the letter of a tax number', () => {
    expect(['12345678-z', 'ESB12345674', 'x1234567l'].map(spanishTaxId)).toEqual(['12345678Z', 'B12345674', 'X1234567L'])
    expect(['12345678A', 'B12345678', 'hola', ''].map(spanishTaxId)).toEqual([null, null, null, null])
  })
})
