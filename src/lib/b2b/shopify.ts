import { adminGraphql, getShopifyConfig } from '@/lib/shopify/admin'
import { upsertShopifyCustomer } from '@/lib/shopify/customers'
import { logActivity, notify } from '@/lib/contacts'
import type { JobOutcome } from './jobs'

/** Shopify is the permanent record: Meta keeps a lead for 90 days only. */

type UserErrors = Array<{ field?: string[]; message: string }>
const messages = (errors: UserErrors | undefined) => (errors ?? []).map((e) => e.message).join('; ')

/** A verified lead becomes a customer, tagged and with its B2B details. */
export async function syncLeadCustomer(db: any, lead: any): Promise<JobOutcome> {
  // Only real businesses reach the store. Junk leads never do.
  if (!lead.verified_at) return { result: 'cancel', reason: 'the lead is not verified' }
  const config = await getShopifyConfig(lead.user_id)
  if (!config) return { result: 'retry', error: 'Shopify is not connected' }

  const { data: contact } = await db
    .from('contacts').select('name, email, phone, chat_summary').eq('id', lead.contact_id).maybeSingle()
  if (!contact?.phone) return { result: 'fail', error: 'the lead has no phone number' }

  // Never touches marketing consent — see upsertShopifyCustomer.
  const res = await upsertShopifyCustomer(config.store_domain, {
    email: contact.email,
    phone: contact.phone,
    name: contact.name,
    tags: ['b2b', ...(lead.segment ? [lead.segment] : [])],
  })
  if (!res.ok || !res.id) return { result: 'retry', error: res.error ?? 'Shopify returned no customer' }

  const fields: Array<[string, string | null]> = [
    ['business_name', lead.business_name],
    ['postal_code', lead.postal_code],
    ['segment', lead.segment],
    ['meta_lead_id', lead.meta_lead_id],
  ]
  const metafields = fields
    .filter(([, value]) => value?.trim())
    .map(([key, value]) => ({
      ownerId: res.id,
      namespace: 'b2b',
      key,
      type: 'single_line_text_field',
      value: value!.replace(/\s+/g, ' ').trim(),
    }))
  if (metafields.length) {
    const set = await adminGraphql<any>(
      config.store_domain, config.token,
      `mutation Details($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
      { metafields }
    )
    const problem = set.ok ? messages(set.data?.metafieldsSet?.userErrors) : set.error
    if (problem) return { result: 'retry', error: `customer saved, details not: ${problem}` }
  }

  if (contact.chat_summary?.trim()) {
    const note = await saveSummaryToShopify(lead.user_id, res.id, contact.chat_summary)
    if (!note.ok) return { result: 'retry', error: `customer saved, summary not: ${note.error}` }
  }

  await db
    .from('b2b_leads')
    .update({ shopify_customer_id: res.id, shopify_synced_at: new Date().toISOString() })
    .eq('id', lead.id)
  return { result: 'done' }
}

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

/**
 * Create the wholesale company WITHOUT permission to order.
 *
 * companyCreate gives a contact the "Ordering only" role when it is sent
 * along with a location, so the contact is attached in a second call and the
 * roles are read back afterwards. If Shopify granted one anyway it is
 * reported loudly: approving a company is a person's decision, made in
 * Shopify, never here.
 */
export async function createLeadCompany(
  db: any,
  lead: any
): Promise<{ ok: true; companyId: string; warning?: string } | { ok: false; error: string }> {
  if (lead.shopify_company_id) return { ok: false, error: 'This lead already has a company in Shopify' }
  if (!lead.shopify_customer_id) return { ok: false, error: 'Save the lead as a Shopify customer first' }
  const missing = [
    [lead.business_name, 'company name'],
    [lead.tax_id, 'NIF'],
    [lead.address, 'address'],
  ].filter(([v]) => !v).map(([, name]) => name)
  if (missing.length) return { ok: false, error: `Still missing: ${missing.join(', ')}` }

  const config = await getShopifyConfig(lead.user_id)
  if (!config) return { ok: false, error: 'Shopify is not connected' }
  const call = <T,>(query: string, variables: Record<string, unknown>) =>
    adminGraphql<T>(config.store_domain, config.token, query, variables)

  // externalId is the NIF and Shopify keeps it unique, so the same business
  // can never be created twice even if this search misses it.
  const nif = String(lead.tax_id).replace(/[^a-z0-9]/gi, '').toUpperCase()
  const found = await call<any>(
    `query Existing($q: String!) { companies(first: 1, query: $q) { nodes { id name } } }`,
    { q: `external_id:"${nif}"` }
  )
  if (!found.ok) return { ok: false, error: found.error }
  const existing = found.data?.companies?.nodes?.[0]
  if (existing) return { ok: false, error: `"${existing.name}" is already in Shopify with this NIF` }

  const created = await call<any>(
    `mutation Create($input: CompanyCreateInput!) {
      companyCreate(input: $input) { company { id } userErrors { field message } }
    }`,
    {
      input: {
        company: { name: lead.business_name, externalId: nif },
        companyLocation: {
          name: lead.business_name,
          taxRegistrationId: nif,
          billingSameAsShipping: true,
          shippingAddress: {
            recipient: lead.business_name,
            address1: lead.address,
            zip: lead.postal_code ?? undefined,
            countryCode: 'ES',
          },
        },
      },
    }
  )
  const createError = created.ok ? messages(created.data?.companyCreate?.userErrors) : created.error
  const companyId = created.ok ? created.data?.companyCreate?.company?.id : null
  if (createError || !companyId) return { ok: false, error: createError || 'Shopify returned no company' }

  await db.from('b2b_leads').update({ shopify_company_id: companyId }).eq('id', lead.id)

  const assigned = await call<any>(
    `mutation Contact($companyId: ID!, $customerId: ID!) {
      companyAssignCustomerAsContact(companyId: $companyId, customerId: $customerId) {
        companyContact { id } userErrors { field message }
      }
    }`,
    { companyId, customerId: lead.shopify_customer_id }
  )
  const contactError = assigned.ok ? messages(assigned.data?.companyAssignCustomerAsContact?.userErrors) : assigned.error

  const roles = await call<any>(
    `query Roles($id: ID!) { company(id: $id) { locations(first: 5) { nodes { id roleAssignments(first: 5) { nodes { id } } } } } }`,
    { id: companyId }
  )
  const locations: any[] = roles.ok ? (roles.data?.company?.locations?.nodes ?? []) : []
  const canOrder = locations.some((l) => l.roleAssignments?.nodes?.length > 0)

  const warning = [
    contactError && `the contact was not attached: ${contactError}`,
    canOrder && 'Shopify gave this company permission to order — remove it there if you have not approved it',
    !roles.ok && 'could not check whether it is able to order — look in Shopify',
  ].filter(Boolean).join('; ')

  await logActivity(db, lead.user_id, {
    kind: 'system', title: 'Company created in Shopify', detail: `${lead.business_name} — waiting for approval`, contactId: lead.contact_id ?? undefined,
  })
  if (warning) await notify(db, lead.user_id, 'warning', `Company ${lead.business_name}: ${warning}`, `/leads?id=${lead.id}`)
  return { ok: true, companyId, ...(warning ? { warning } : {}) }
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
