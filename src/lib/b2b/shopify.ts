import { adminGraphql, getShopifyConfig } from '@/lib/shopify/admin'
import { upsertShopifyCustomer } from '@/lib/shopify/customers'
import { logActivity, notify } from '@/lib/contacts'
import { cleanEmail } from '@/lib/email/text'
import { SEGMENT_LABEL, type Segment } from './facts'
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
  if (!contact?.phone && !contact?.email) return { result: 'fail', error: 'the lead has no phone number and no email' }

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

/* ------------------------------------------------------------------ */
/* Wholesale account request                                           */
/* ------------------------------------------------------------------ */

/** Marks a company as ours, and makes a second one impossible: Shopify keeps it unique. */
export const companyExternalId = (leadId: string) => `lead-${leadId}`

export type CompanyRequest =
  | { ok: true; companyId: string; existing: boolean; warning?: string }
  /** `final`: a person has to change something first. */
  | { ok: false; error: string; final: boolean }

/** What the lead told us, for whoever approves the company in Shopify. */
export function companyNote(lead: any): string {
  const lines: Array<[string, unknown]> = [
    ['Origen', [lead.form_name ? `formulario ${lead.form_name}` : lead.source === 'email' ? 'Email' : 'WhatsApp', lead.campaign_name].filter(Boolean).join(' · ')],
    ['Tipo', lead.segment ? SEGMENT_LABEL[lead.segment as Segment] : lead.business_type],
    ['Código postal', lead.postal_code],
    ['Web, Instagram o Maps', lead.link],
    ['Provincias', lead.provinces],
    ['Puntos de venta', lead.sales_points],
    ['NIF', lead.tax_id],
    ['Dirección', lead.address],
  ]
  return ['Solicitud creada por Wasify. Todavía sin permiso para hacer pedidos.',
    ...lines.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, ' ').trim()}`),
  ].join('\n').slice(0, 4000)
}

const COMPANY_FIELDS = `id name
  contacts(first: 5) { nodes { id customer { id } } }
  mainContact { id }
  locations(first: 5) { nodes { id roleAssignments(first: 5) { nodes { id } } } }`

/** Has a person given this company permission to order? */
const canOrder = (company: any) => (company?.locations?.nodes ?? []).some((l: any) => l.roleAssignments?.nodes?.length > 0)

/**
 * A company in Shopify from what the lead told us, WITHOUT permission to
 * order: it waits in Shopify until a person approves it.
 *
 * companyCreate gives a contact the "Ordering only" role when it is sent
 * along with the company, so the contact is attached in a second call and the
 * roles are read back afterwards. If Shopify granted one anyway it is
 * reported loudly: approving a company is a person's decision.
 *
 * Safe to repeat from any point: each step first looks at what is there.
 */
export async function requestLeadCompany(db: any, lead: any): Promise<CompanyRequest> {
  const stop = (error: string): CompanyRequest => ({ ok: false, error, final: true })
  const retry = (error: string): CompanyRequest => ({ ok: false, error, final: false })
  if (lead.is_test) return stop('test lead')

  const { data: contact } = lead.contact_id
    ? await db.from('contacts').select('name, email, phone').eq('id', lead.contact_id).maybeSingle()
    : { data: null }
  const email = cleanEmail(contact?.email)
  if (!email) return stop('Shopify needs an email address for the company. Add it to the contact first')
  const config = await getShopifyConfig(lead.user_id)
  if (!config) return retry('Shopify is not connected')

  const call = async (query: string, variables: Record<string, unknown>, field?: string) => {
    const res = await adminGraphql<any>(config.store_domain, config.token, query, variables)
    if (!res.ok) return { data: null, error: res.error }
    return { data: field ? res.data?.[field] : res.data, error: field ? messages(res.data?.[field]?.userErrors) : '' }
  }
  const save = async (patch: Record<string, unknown>) => {
    const { error } = await db.from('b2b_leads').update(patch).eq('id', lead.id)
    if (error) throw new Error(`lead: ${error.message}`)
    Object.assign(lead, patch)
  }

  /* ------------------- are they a customer already? ------------------- */
  const found = await call(
    `query Person($q: String!) { customers(first: 5, query: $q) { nodes { id email companyContactProfiles { id company { ${COMPANY_FIELDS} } } } } }`,
    { q: `email:"${email.replace(/["\\]/g, '')}"` }
  )
  if (found.error) return retry(found.error)
  const customer = (found.data?.customers?.nodes ?? []).find((c: any) => c.email?.toLowerCase() === email) ?? null
  const theirs = customer?.companyContactProfiles?.[0]?.company ?? null
  if (theirs && theirs.id !== lead.shopify_company_id) {
    await save({ shopify_customer_id: customer.id, shopify_company_id: theirs.id })
    await notify(db, lead.user_id, 'info', `${lead.business_name || contact.name || email} already has the company "${theirs.name}" in Shopify. The lead was linked to it and nothing new was created.`, `/leads?id=${lead.id}`)
    if (canOrder(theirs)) await (await import('./stages')).accountApproved(db, lead.user_id, lead)
    return { ok: true, companyId: theirs.id, existing: true }
  }

  /* ---------------------------- the company --------------------------- */
  const nif = String(lead.tax_id ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase() || null
  const name = (lead.business_name || contact.name || email).trim().slice(0, 200)
  let created = false
  if (!lead.shopify_company_id) {
    if (nif) {
      const { data: twin } = await db.from('b2b_leads').select('id, business_name').eq('user_id', lead.user_id).ilike('tax_id', nif)
        .not('shopify_company_id', 'is', null).neq('id', lead.id).limit(1).maybeSingle()
      if (twin) return stop(`"${twin.business_name ?? 'Another lead'}" already has a company with this NIF`)
    }
    const made = await call(
      `mutation Create($input: CompanyCreateInput!) { companyCreate(input: $input) { company { id } userErrors { field message code } } }`,
      {
        input: {
          company: { name, note: companyNote(lead), externalId: companyExternalId(lead.id) },
          companyLocation: {
            name,
            buyerExperienceConfiguration: { editableShippingAddress: true },
            ...(nif ? { taxRegistrationId: nif } : {}),
            ...(lead.address
              ? {
                  billingSameAsShipping: true,
                  shippingAddress: { recipient: name, address1: lead.address, zip: lead.postal_code ?? undefined, countryCode: 'ES' },
                }
              : {}),
          },
        },
      },
      'companyCreate'
    )
    let companyId = made.data?.company?.id ?? null
    if (!companyId && (/taken/i.test(made.error) || made.data?.userErrors?.some((e: any) => e.code === 'TAKEN'))) {
      // An earlier run got this far and then lost the answer.
      const ours = await call(`query Ours($q: String!) { companies(first: 1, query: $q) { nodes { id } } }`, { q: `external_id:"${companyExternalId(lead.id)}"` })
      companyId = ours.data?.companies?.nodes?.[0]?.id ?? null
    }
    if (!companyId) return made.data ? stop(made.error || 'Shopify returned no company') : retry(made.error)
    await save({ shopify_company_id: companyId })
    created = true
  }
  const companyId = lead.shopify_company_id as string

  /* ---------------------------- the person ---------------------------- */
  const read = () => call(`query Company($id: ID!) { company(id: $id) { ${COMPANY_FIELDS} } }`, { id: companyId })
  let now = await read()
  if (now.error) return retry(now.error)
  if (!now.data?.company) return stop('The company of this lead was deleted in Shopify')

  let warning = ''
  if (!now.data.company.contacts.nodes.length) {
    const [firstName, ...rest] = (contact.name ?? '').trim().split(/\s+/).filter(Boolean)
    const add = (phone: boolean) => call(
      `mutation Contact($companyId: ID!, $input: CompanyContactInput!) { companyContactCreate(companyId: $companyId, input: $input) { companyContact { id } userErrors { field message } } }`,
      {
        companyId,
        input: { email, ...(firstName ? { firstName } : {}), ...(rest.length ? { lastName: rest.join(' ') } : {}), ...(phone ? { phone: `+${contact.phone}` } : {}) },
      },
      'companyContactCreate'
    )
    let joined = customer
      ? await call(
          `mutation Contact($companyId: ID!, $customerId: ID!) { companyAssignCustomerAsContact(companyId: $companyId, customerId: $customerId) { companyContact { id } userErrors { field message } } }`,
          { companyId, customerId: customer.id }, 'companyAssignCustomerAsContact'
        )
      : await add(!!contact.phone)
    // The number may belong to another customer; the person matters more.
    if (!customer && joined.error && contact.phone && joined.data) joined = await add(false)
    if (joined.error || !joined.data?.companyContact?.id) {
      if (!joined.data) return retry(`company created, contact not attached: ${joined.error}`)
      warning = `the contact was not attached: ${joined.error || 'no answer'}`
    }
    now = await read()
    if (now.error) return retry(now.error)
  }

  const company = now.data.company
  const person = company.contacts.nodes[0]
  if (person && !company.mainContact) {
    const main = await call(
      `mutation Main($companyContactId: ID!, $companyId: ID!) { companyAssignMainContact(companyContactId: $companyContactId, companyId: $companyId) { company { id } userErrors { field message } } }`,
      { companyContactId: person.id, companyId }, 'companyAssignMainContact'
    )
    if (main.error) warning = [warning, `no main contact: ${main.error}`].filter(Boolean).join('; ')
  }
  if (person?.customer?.id) await save({ shopify_customer_id: person.customer.id })

  if (canOrder(company) && !lead.account_active_at && created) {
    warning = [warning, 'Shopify gave this company permission to order. Remove it there if you have not approved it'].filter(Boolean).join('; ')
  }
  if (created) {
    await logActivity(db, lead.user_id, {
      kind: 'system', title: 'Company account requested in Shopify', detail: `${name}, waiting for approval`, contactId: lead.contact_id ?? undefined,
    })
  }
  if (warning) await notify(db, lead.user_id, 'warning', `Company ${name}: ${warning}`, `/leads?id=${lead.id}`)
  return { ok: true, companyId, existing: false, ...(warning ? { warning } : {}) }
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
