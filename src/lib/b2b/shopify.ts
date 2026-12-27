import { adminGraphql, getShopifyConfig } from '@/lib/shopify/admin'
import { logActivity, notify } from '@/lib/contacts'
import { cleanEmail } from '@/lib/email/text'
import { provinceCode } from '@/lib/spain'
import { getB2bConfig } from './config'
import { SEGMENT_LABEL, type Segment } from './facts'

/** Shopify is the permanent record: Meta keeps a lead for 90 days only. */

type UserErrors = Array<{ field?: string[]; message: string }>
const messages = (errors: UserErrors | undefined) => (errors ?? []).map((e) => e.message).join('; ')

const NOTE_MARK = '[Wasify B2B]'

/** Our line in the customer note. Whatever the team wrote there stays. */
export function noteWithSummary(note: string | null | undefined, summary: string): string {
  const others = (note ?? '').split('\n').filter((line) => !line.startsWith(NOTE_MARK)).join('\n').trim()
  return [others, `${NOTE_MARK} ${summary.replace(/\s+/g, ' ').trim()}`].filter(Boolean).join('\n')
}

export async function saveSummaryToShopify(userId: string, customerId: string | null, summary: string): Promise<{ ok: boolean; error?: string }> {
  if (!customerId) return { ok: false, error: 'not a Shopify customer yet' }
  const config = await getShopifyConfig(userId)
  if (!config) return { ok: false, error: 'Shopify is not connected' }
  const current = await adminGraphql<any>(config.store_domain, config.token, `query Note($id: ID!) { customer(id: $id) { note } }`, { id: customerId })
  if (!current.ok) return { ok: false, error: current.error }
  if (!current.data?.customer) return { ok: false, error: 'the Shopify customer no longer exists' }
  const saved = await adminGraphql<any>(
    config.store_domain, config.token,
    `mutation Note($input: CustomerInput!) { customerUpdate(input: $input) { userErrors { field message } } }`,
    { input: { id: customerId, note: noteWithSummary(current.data.customer.note, summary) } }
  )
  const error = saved.ok ? messages(saved.data?.customerUpdate?.userErrors) : saved.error
  return error ? { ok: false, error } : { ok: true }
}

/* ------------------------------------------------------------------ */
/* A lead in the store: customer, address, company                     */
/* ------------------------------------------------------------------ */

/** Marks a company as ours, and makes a second one impossible: Shopify keeps it unique. */
export const companyExternalId = (leadId: string) => `lead-${leadId}`

export type SyncResult =
  | { ok: true; companyId: string | null; existing: boolean; warning?: string }
  /** `final`: a person has to change something first. */
  | { ok: false; error: string; final: boolean }

const NOTE_START = 'Request created by the B2B app.'

/** What the lead told us, for whoever approves the company in Shopify. */
export function companyNote(lead: any): string {
  const lines: Array<[string, unknown]> = [
    ['Source', [lead.form_name ? `form ${lead.form_name}` : lead.source === 'email' ? 'Email' : 'WhatsApp', lead.campaign_name].filter(Boolean).join(' · ')],
    ['Type', lead.segment ? SEGMENT_LABEL[lead.segment as Segment] : lead.business_type],
    ['Postal code', lead.postal_code],
    ['Website, Instagram or Maps', lead.link],
    ['Provinces', lead.provinces],
    ['Points of sale', lead.sales_points],
    ['NIF', lead.tax_id],
    ['Address', [lead.address, lead.city].filter(Boolean).join(', ')],
  ]
  return [`${NOTE_START} ${lead.account_active_at ? 'The account is open.' : 'No permission to order yet.'}`,
    ...lines.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, ' ').trim()}`),
  ].join('\n').slice(0, 4000)
}

const names = (full: string | null | undefined) => {
  const [firstName, ...rest] = (full ?? '').trim().split(/\s+/).filter(Boolean)
  return { ...(firstName ? { firstName } : {}), ...(rest.length ? { lastName: rest.join(' ') } : {}) }
}

/** What we know of the address. The postal code alone already gives the province. */
export function addressOf(lead: any): { address1?: string; city?: string; zip?: string; countryCode: 'ES' } | null {
  if (!lead.address && !lead.postal_code) return null
  return {
    ...(lead.address ? { address1: lead.address } : {}), ...(lead.city ? { city: lead.city } : {}), ...(lead.postal_code ? { zip: lead.postal_code } : {}),
    countryCode: 'ES',
  }
}

const COMPANY_FIELDS = `id name note externalId
  contacts(first: 5) { nodes { id customer { id } } }
  mainContact { id }
  defaultRole { id }
  locations(first: 5) { nodes { id name shippingAddress { address1 city zip } taxSettings { taxRegistrationId } roleAssignments(first: 5) { nodes { id } } } }`
const CUSTOMER_FIELDS = `id defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } firstName lastName tags numberOfOrders defaultAddress { id } companyContactProfiles { id company { ${COMPANY_FIELDS} } }`

const plain = (customer: any) =>
  customer && { ...customer, email: customer.defaultEmailAddress?.emailAddress ?? null, phone: customer.defaultPhoneNumber?.phoneNumber ?? null }

/** Has a person given this company permission to order? */
const canOrder = (company: any) => (company?.locations?.nodes ?? []).some((l: any) => l.roleAssignments?.nodes?.length > 0)

type Call = (query: string, variables: Record<string, unknown>, field?: string) => Promise<{ data: any; error: string; codes: string[] }>

/** `data` null: Shopify was not reached or refused the call. An error with data: it did not like what we sent. */
const caller = (config: { store_domain: string; token: string }): Call => async (query, variables, field) => {
  const res = await adminGraphql<any>(config.store_domain, config.token, query, variables)
  if (!res.ok) return { data: null, error: res.error, codes: [] }
  const data = field ? res.data?.[field] : res.data
  return { data, error: field ? messages(data?.userErrors) : '', codes: (data?.userErrors ?? []).map((e: any) => e.code).filter(Boolean) }
}

/** Stops the run. `final`: trying again changes nothing. */
class Stop extends Error {
  constructor(message: string, readonly final: boolean) { super(message) }
}
const must = <T extends { data: any; error: string }>(res: T, what: string, final = !!res.data): T => {
  if (res.error || !res.data) throw new Stop(`${what}: ${res.error || 'no answer'}`, final)
  return res
}

/** Found by email, else by phone, else made new. Marketing consent is never touched. */
async function saveCustomer(call: Call, lead: any, contact: any, email: string | null, warn: (text: string) => void): Promise<any> {
  const phone = contact.phone ? `+${contact.phone}` : null
  const search = async (q: string, same: (c: any) => boolean) =>
    (must(await call(`query Person($q: String!) { customers(first: 5, query: $q) { nodes { ${CUSTOMER_FIELDS} } } }`, { q }), 'customer not looked up').data.customers?.nodes ?? []).map(plain).find(same) ?? null

  let customer = lead.shopify_customer_id
    ? plain(must(await call(`query Person($id: ID!) { customer(id: $id) { ${CUSTOMER_FIELDS} } }`, { id: lead.shopify_customer_id }), 'customer not looked up').data.customer)
    : null
  if (!customer && email) customer = await search(`email:"${email.replace(/["\\]/g, '')}"`, (c) => c.email?.toLowerCase() === email)
  if (!customer && !email) customer = await search(`phone:"${phone}"`, (c) => c.phone === phone)

  const save = (field: 'customerCreate' | 'customerUpdate', input: Record<string, unknown>) =>
    call(`mutation Person($input: CustomerInput!) { ${field}(input: $input) { customer { ${CUSTOMER_FIELDS} } userErrors { field message } } }`, { input }, field)

  if (!customer) {
    const input = { ...names(contact.name), ...(email ? { email } : {}) }
    let made = await save('customerCreate', { ...input, ...(phone ? { phone } : {}) })
    // The number may belong to another customer; the person matters more.
    if (!made.data?.customer && made.data && phone && email) made = await save('customerCreate', input)
    if (!made.data?.customer) throw new Stop(`customer not created: ${made.error || 'no answer'}`, !!made.data)
    customer = plain(made.data.customer)
  } else {
    // Fills gaps. An email is replaced only where nobody has bought or signed in with it yet.
    const change = {
      ...(!customer.firstName && !customer.lastName ? names(contact.name) : {}),
      ...(email && customer.email?.toLowerCase() !== email && (!customer.email || !Number(customer.numberOfOrders)) ? { email } : {}),
      ...(phone && !customer.phone ? { phone } : {}),
    }
    for (const [key, value] of Object.entries(change)) {
      const saved = await save('customerUpdate', { id: customer.id, [key]: value })
      if (!saved.data) throw new Stop(`customer not updated: ${saved.error}`, false)
      if (saved.data.customer) customer = plain(saved.data.customer)
      else if (key === 'email') warn(`the new email was not accepted: ${saved.error}`)
    }
  }

  const tags = ['b2b', ...(lead.segment ? [lead.segment] : [])]
  const has = (tag: string) => (customer.tags ?? []).some((t: string) => t.toLowerCase() === tag.toLowerCase())
  const add = tags.filter((t) => !has(t))
  const old = Object.keys(SEGMENT_LABEL).filter((s) => lead.segment && s !== lead.segment && has(s))
  if (add.length) must(await call(`mutation Tags($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }`, { id: customer.id, tags: add }, 'tagsAdd'), 'tags not saved')
  if (old.length) must(await call(`mutation Tags($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { field message } } }`, { id: customer.id, tags: old }, 'tagsRemove'), 'tags not saved')

  const metafields = Object.entries({ business_name: lead.business_name, postal_code: lead.postal_code, segment: lead.segment, meta_lead_id: lead.meta_lead_id })
    .filter(([, value]) => value?.trim())
    .map(([key, value]) => ({ ownerId: customer.id, namespace: 'b2b', key, type: 'single_line_text_field', value: value.replace(/\s+/g, ' ').trim() }))
  if (metafields.length) {
    must(await call(`mutation Details($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { userErrors { field message } } }`, { metafields }, 'metafieldsSet'), 'details not saved')
  }
  return customer
}

/** The address in the customer's address book: one entry of ours, kept up to date. Theirs are left alone. */
async function saveAddress(call: Call, lead: any, contact: any, customer: any, warn: (text: string) => void): Promise<string | null> {
  const known = addressOf(lead)
  if (!known) return null
  const province = provinceCode(lead.postal_code)
  const address = {
    ...known, ...names(contact.name), ...(province ? { provinceCode: province } : {}),
    ...(lead.business_name ? { company: lead.business_name } : {}), ...(contact.phone ? { phone: `+${contact.phone}` } : {}),
  }
  if (lead.shopify_address_id) {
    const saved = await call(
      `mutation Address($customerId: ID!, $addressId: ID!, $address: MailingAddressInput!) { customerAddressUpdate(customerId: $customerId, addressId: $addressId, address: $address) { address { id } userErrors { field message } } }`,
      { customerId: customer.id, addressId: lead.shopify_address_id, address }, 'customerAddressUpdate'
    )
    if (saved.data?.address) return null
  }
  const made = await call(
    `mutation Address($customerId: ID!, $address: MailingAddressInput!, $first: Boolean) { customerAddressCreate(customerId: $customerId, address: $address, setAsDefault: $first) { address { id } userErrors { field message } } }`,
    { customerId: customer.id, address, first: !customer.defaultAddress || customer.defaultAddress.id === lead.shopify_address_id }, 'customerAddressCreate'
  )
  if (!made.data) throw new Stop(`address not saved: ${made.error}`, false)
  // Part of an address may not be enough for Shopify. The rest is still to come.
  if (!made.data.address && lead.address) warn(`the address was not accepted: ${made.error}`)
  return made.data.address?.id ?? null
}

/**
 * Bring the store up to date with a lead: the customer with name, email,
 * phone, address and tags, and the company with address and NIF.
 *
 * The company comes WITHOUT permission to order: it waits until a person
 * presses "Approve account", unless Setup says accounts open by themselves.
 *
 * Safe to repeat from any point, and meant to be: it runs again whenever a
 * detail is new or corrected, and each step first looks at what is there.
 */
export async function syncLead(db: any, lead: any): Promise<SyncResult> {
  if (lead.is_test) return { ok: false, error: 'test lead', final: true }
  const { data: contact } = lead.contact_id
    ? await db.from('contacts').select('name, email, phone, chat_summary').eq('id', lead.contact_id).maybeSingle()
    : { data: null }
  const email = cleanEmail(contact?.email)
  if (!contact || (!email && !contact.phone)) return { ok: false, error: 'the lead has no phone number and no email', final: true }
  const config = await getShopifyConfig(lead.user_id)
  if (!config) return { ok: false, error: 'Shopify is not connected', final: false }

  const call = caller(config)
  const warnings: string[] = []
  const warn = (text: string) => { warnings.push(text) }
  const save = async (patch: Record<string, unknown>) => {
    const { error } = await db.from('b2b_leads').update(patch).eq('id', lead.id)
    if (error) throw new Error(`lead: ${error.message}`)
    Object.assign(lead, patch)
  }
  const who = lead.business_name || contact.name || email || `+${contact.phone}`

  try {
    /* ------------------------------ the person ----------------------------- */
    const customer = await saveCustomer(call, lead, contact, email, warn)
    if (customer.id !== lead.shopify_customer_id) await save({ shopify_customer_id: customer.id, shopify_address_id: null })
    const addressId = await saveAddress(call, lead, contact, customer, warn)
    if (addressId) await save({ shopify_address_id: addressId })
    if (contact.chat_summary?.trim()) {
      const note = await saveSummaryToShopify(lead.user_id, customer.id, contact.chat_summary)
      if (!note.ok) throw new Stop(`customer saved, summary not: ${note.error}`, false)
    }
    await save({ shopify_synced_at: new Date().toISOString() })

    /* ----------------------------- the company ----------------------------- */
    const theirs = customer.companyContactProfiles?.[0]?.company ?? null
    const linked = !!theirs && theirs.id !== lead.shopify_company_id
    if (linked) {
      await save({ shopify_company_id: theirs.id })
      if (theirs.externalId !== companyExternalId(lead.id)) {
        await notify(db, lead.user_id, 'info', `${who} already has the company "${theirs.name}" in Shopify. The lead was linked to it and nothing new was created.`, `/leads?id=${lead.id}`)
      }
      if (canOrder(theirs)) await (await import('./stages')).accountApproved(db, lead.user_id, lead)
    }
    // Shopify takes nobody without an email as the contact of a company.
    const created = !lead.shopify_company_id && !!email && await createCompany(db, call, lead, who, save)
    if (lead.shopify_company_id) await saveCompany(call, lead, who, customer, warn)

    if (created) {
      await logActivity(db, lead.user_id, {
        kind: 'system', title: 'Company account requested in Shopify', detail: `${who}, waiting for approval`, contactId: lead.contact_id ?? undefined,
      })
    }
    // What distributors get is agreed by hand, so their account never opens by itself.
    if (lead.shopify_company_id && !lead.account_active_at && ['SAL', 'TIE'].includes(lead.segment) && !lead.closed_at && (await getB2bConfig(db, lead.user_id)).account_auto_open) {
      const opened = await openAccount(db, lead)
      if (!opened.ok) warn(`the account did not open: ${opened.error}`)
    }
    const warning = warnings.join('; ')
    if (warning) await notify(db, lead.user_id, 'warning', `${who} in Shopify: ${warning}`, `/leads?id=${lead.id}`)
    return { ok: true, companyId: lead.shopify_company_id ?? null, existing: linked, ...(warning ? { warning } : {}) }
  } catch (e) {
    if (e instanceof Stop) return { ok: false, error: e.message, final: e.final }
    throw e
  }
}

const nifOf = (lead: any) => String(lead.tax_id ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase() || null

async function createCompany(db: any, call: Call, lead: any, who: string, save: (patch: Record<string, unknown>) => Promise<void>): Promise<boolean> {
  const nif = nifOf(lead)
  if (nif) {
    const { data: twin } = await db.from('b2b_leads').select('id, business_name').eq('user_id', lead.user_id).ilike('tax_id', nif)
      .not('shopify_company_id', 'is', null).neq('id', lead.id).limit(1).maybeSingle()
    if (twin) throw new Stop(`"${twin.business_name ?? 'Another lead'}" already has a company with this NIF`, true)
  }
  const name = who.trim().slice(0, 200)
  // Address and NIF follow in a call of their own: a mistake in one must not cost the company.
  const made = await call(
    `mutation Create($input: CompanyCreateInput!) { companyCreate(input: $input) { company { id } userErrors { field message code } } }`,
    { input: { company: { name, note: companyNote(lead), externalId: companyExternalId(lead.id) }, companyLocation: { name, buyerExperienceConfiguration: { editableShippingAddress: true } } } },
    'companyCreate'
  )
  let companyId = made.data?.company?.id ?? null
  if (!companyId && (/taken/i.test(made.error) || made.codes.includes('TAKEN'))) {
    // An earlier run got this far and then lost the answer.
    const ours = await call(`query Ours($q: String!) { companies(first: 1, query: $q) { nodes { id } } }`, { q: `external_id:"${companyExternalId(lead.id)}"` })
    companyId = ours.data?.companies?.nodes?.[0]?.id ?? null
  }
  if (!companyId) throw new Stop(made.error || 'Shopify returned no company', !!made.data)
  await save({ shopify_company_id: companyId })
  return true
}

const readCompany = async (call: Call, companyId: string) => {
  const { data } = must(await call(`query Company($id: ID!) { company(id: $id) { ${COMPANY_FIELDS} } }`, { id: companyId }), 'company not read')
  if (!data.company) throw new Stop('The company of this lead was deleted in Shopify', true)
  return data.company
}

/** The person, the address and the NIF of the company. A company we did not make only gets what it lacks. */
async function saveCompany(call: Call, lead: any, who: string, customer: any, warn: (text: string) => void) {
  let company = await readCompany(call, lead.shopify_company_id)
  const tell = (what: string, res: { data: any; error: string }) => {
    if (!res.data) throw new Stop(`${what}: ${res.error}`, false)
    if (res.error) warn(`${what}: ${res.error}`)
  }
  if (!company.contacts.nodes.length && customer.email) {
    // Not companyCreate with a contact: that one hands out the permission to order on the way.
    tell('the contact was not attached', await call(
      `mutation Contact($companyId: ID!, $customerId: ID!) { companyAssignCustomerAsContact(companyId: $companyId, customerId: $customerId) { companyContact { id } userErrors { field message } } }`,
      { companyId: company.id, customerId: customer.id }, 'companyAssignCustomerAsContact'
    ))
    company = await readCompany(call, company.id)
  }
  const person = company.contacts.nodes[0]
  if (person && !company.mainContact) {
    tell('no main contact', await call(
      `mutation Main($companyContactId: ID!, $companyId: ID!) { companyAssignMainContact(companyContactId: $companyContactId, companyId: $companyId) { company { id } userErrors { field message } } }`,
      { companyContactId: person.id, companyId: company.id }, 'companyAssignMainContact'
    ))
  }

  const ours = company.externalId === companyExternalId(lead.id)
  const place = company.locations.nodes[0]
  if (!place) return
  const address = lead.address ? addressOf(lead) : null
  const there = place.shippingAddress
  const same = there && address && ['address1', 'city', 'zip'].every((k) => (there[k] ?? '') === ((address as any)[k] ?? ''))
  if (address && !same && (ours || !there)) {
    const province = provinceCode(lead.postal_code)
    tell('the address was not accepted', await call(
      `mutation Address($locationId: ID!, $address: CompanyAddressInput!) { companyLocationAssignAddress(locationId: $locationId, address: $address, addressTypes: [SHIPPING, BILLING]) { addresses { id } userErrors { field message } } }`,
      { locationId: place.id, address: { ...address, recipient: who.slice(0, 200), ...(province ? { zoneCode: province } : {}) } }, 'companyLocationAssignAddress'
    ))
  }
  const nif = nifOf(lead)
  const nifThere = place.taxSettings?.taxRegistrationId ?? null
  if (nif && nif !== nifThere && (ours || !nifThere)) {
    tell('the NIF was not accepted', await call(
      `mutation Tax($id: ID!, $nif: String!) { companyLocationTaxSettingsUpdate(companyLocationId: $id, taxRegistrationId: $nif) { companyLocation { id } userErrors { field message } } }`,
      { id: place.id, nif }, 'companyLocationTaxSettingsUpdate'
    ))
  }
  if (ours) await saveNote(call, lead, company, who)
}

/** Name and note of a company we made. A note somebody has rewritten stays theirs. */
async function saveNote(call: Call, lead: any, company: any, who: string) {
  const name = who.trim().slice(0, 200)
  const note = companyNote(lead)
  const change = { ...(company.name !== name ? { name } : {}), ...((!company.note || company.note.startsWith(NOTE_START)) && company.note !== note ? { note } : {}) }
  if (!Object.keys(change).length) return
  must(await call(`mutation Company($id: ID!, $input: CompanyInput!) { companyUpdate(companyId: $id, input: $input) { company { id } userErrors { field message } } }`, { id: company.id, input: change }, 'companyUpdate'), 'company not updated')
  const place = company.locations.nodes[0]
  if (change.name && place?.name === company.name) {
    must(await call(`mutation Place($id: ID!, $input: CompanyLocationUpdateInput!) { companyLocationUpdate(companyLocationId: $id, input: $input) { companyLocation { id } userErrors { field message } } }`, { id: place.id, input: { name } }, 'companyLocationUpdate'), 'company not updated')
  }
}

/** The yes of a person: from now on this client orders at wholesale prices. */
export async function openAccount(db: any, lead: any): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!lead.shopify_company_id) return { ok: false, error: 'There is no company in Shopify yet' }
  const config = await getShopifyConfig(lead.user_id)
  if (!config) return { ok: false, error: 'Shopify is not connected' }
  const call = caller(config)
  try {
    const company = await readCompany(call, lead.shopify_company_id)
    if (!canOrder(company)) {
      const person = company.mainContact ?? company.contacts.nodes[0]
      const place = company.locations.nodes[0]
      if (!person) throw new Stop('The company has no contact yet. Add the email of the lead first', true)
      if (!place || !company.defaultRole) throw new Stop('The company has no location in Shopify', true)
      must(await call(
        `mutation Open($person: ID!, $role: ID!, $place: ID!) { companyContactAssignRole(companyContactId: $person, companyContactRoleId: $role, companyLocationId: $place) { companyContactRoleAssignment { id } userErrors { field message } } }`,
        { person: person.id, role: company.defaultRole.id, place: place.id }, 'companyContactAssignRole'
      ), 'Shopify did not open the account')
    }
    await (await import('./stages')).accountApproved(db, lead.user_id, lead)
    if (company.externalId === companyExternalId(lead.id)) await saveNote(call, lead, company, company.name)
    return { ok: true }
  } catch (e) {
    if (e instanceof Stop) return { ok: false, error: e.message }
    throw e
  }
}

/**
 * Companies approved in Shopify whose webhook never reached us. The webhook
 * says it at once; this only makes sure it is said at all.
 */
export async function pollApprovals(db: any): Promise<{ checked: number; approved: number }> {
  const out = { checked: 0, approved: 0 }
  const { data: tenants } = await db.from('b2b_config').select('user_id').eq('company_request_enabled', true)
  for (const { user_id: userId } of tenants ?? []) {
    const config = await getShopifyConfig(userId)
    if (!config) continue
    const { data: waiting } = await db.from('b2b_leads').select('*').eq('user_id', userId)
      .not('shopify_company_id', 'is', null).is('account_active_at', null).is('closed_at', null).is('duplicate_of', null)
      .order('updated_at', { ascending: false }).limit(100)
    if (!waiting?.length) continue
    const res = await adminGraphql<any>(
      config.store_domain, config.token,
      `query Waiting($ids: [ID!]!) { nodes(ids: $ids) { ... on Company { id locations(first: 5) { nodes { roleAssignments(first: 1) { nodes { id } } } } } } }`,
      { ids: waiting.map((l: any) => l.shopify_company_id) }
    )
    if (!res.ok) throw new Error(res.error)
    out.checked += waiting.length
    for (const company of res.data?.nodes ?? []) {
      if (!company || !canOrder(company)) continue
      const lead = waiting.find((l: any) => l.shopify_company_id === company.id)
      if (lead && (await (await import('./stages')).accountApproved(db, userId, lead))) out.approved++
    }
  }
  return out
}

/**
 * Is the official map place for this postal code taken? 'unknown' whenever
 * Shopify cannot tell us — nobody is told a place is free on a guess.
 */
export async function checkZone(userId: string, postalCode: string | null | undefined): Promise<'free' | 'taken' | 'unknown'> {
  if (!postalCode) return 'unknown'
  const config = await getShopifyConfig(userId)
  if (!config) return 'unknown'

  let cursor: string | null = null
  for (let page = 0; page < 10; page++) {
    const res: any = await adminGraphql<any>(
      config.store_domain, config.token,
      `query Map($cursor: String) {
        metaobjects(type: "punto_de_venta", first: 250, after: $cursor) {
          nodes { fields { key value } } pageInfo { hasNextPage endCursor }
        }
      }`,
      { cursor }
    )
    if (!res.ok || !res.data?.metaobjects) return 'unknown'
    for (const node of res.data.metaobjects.nodes) {
      const field = (key: string) => node.fields.find((f: any) => f.key === key)?.value
      if (field('activo') === 'true' && String(field('codigo_postal') ?? '').trim() === postalCode) return 'taken'
    }
    if (!res.data.metaobjects.pageInfo.hasNextPage) return 'free'
    cursor = res.data.metaobjects.pageInfo.endCursor
  }
  return 'unknown'
}

/** Copy the live wholesale price list. Prices are read, never calculated. */
export async function syncPriceList(db: any, userId: string, priceListId: string): Promise<{ ok: boolean; count: number; error?: string }> {
  const config = await getShopifyConfig(userId)
  if (!config) return { ok: false, count: 0, error: 'Shopify is not connected' }

  const rows: any[] = []
  const startedAt = new Date().toISOString()
  let cursor: string | null = null
  for (let page = 0; page < 40; page++) {
    const res: any = await adminGraphql<any>(
      config.store_domain, config.token,
      `query Prices($id: ID!, $cursor: String) {
        priceList(id: $id) {
          prices(first: 50, after: $cursor, originType: FIXED) {
            pageInfo { hasNextPage endCursor }
            nodes {
              price { amount }
              variant { id title price product { title } }
              quantityPriceBreaks(first: 20) { nodes { minimumQuantity price { amount } } }
            }
          }
        }
      }`,
      { id: priceListId, cursor }
    )
    if (!res.ok) return { ok: false, count: 0, error: res.error }
    if (!res.data?.priceList) return { ok: false, count: 0, error: 'That price list was not found in this store' }
    const prices = res.data.priceList.prices
    for (const n of prices.nodes) {
      if (!n.variant) continue
      const tiers = [{ min: 1, price: Number(n.price.amount) }]
      for (const b of n.quantityPriceBreaks?.nodes ?? []) tiers.push({ min: b.minimumQuantity, price: Number(b.price.amount) })
      rows.push({
        user_id: userId,
        variant_id: n.variant.id,
        title: n.variant.product?.title ?? 'Producto',
        variant: n.variant.title === 'Default Title' ? null : n.variant.title,
        pvp: Number(n.variant.price),
        tiers: tiers.sort((a, b) => a.min - b.min),
        synced_at: startedAt,
      })
    }
    if (!prices.pageInfo.hasNextPage) break
    cursor = prices.pageInfo.endCursor
  }
  // An empty answer is a problem to report, not a reason to forget every price.
  if (!rows.length) return { ok: false, count: 0, error: 'The price list came back empty — the old prices were kept' }

  const { error } = await db.from('b2b_products').upsert(rows, { onConflict: 'user_id,variant_id' })
  if (error) return { ok: false, count: 0, error: error.message }
  await db.from('b2b_products').delete().eq('user_id', userId).lt('synced_at', startedAt)
  return { ok: true, count: rows.length }
}
