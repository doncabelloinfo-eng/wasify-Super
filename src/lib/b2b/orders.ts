import { findOrCreateContact, findOrCreateEmailContact, notify } from '@/lib/contacts'
import { cleanEmail } from '@/lib/email/text'
import { isValidPhone, sanitizePhone } from '@/lib/phone'
import { adminGraphql, getShopifyConfig } from '@/lib/shopify/admin'
import { getB2bConfig } from './config'
import { stageIndex } from './facts'
import { cancelReorder, enqueueJob } from './jobs'
import { attachDeal } from './leads'
import { companyExternalId } from './shopify'
import { accountApproved, moveLead } from './stages'

/**
 * What Shopify tells us about wholesale clients: accounts and orders.
 *
 * Only leads are looked at. An order from anybody else returns at once and
 * nothing about it is kept, so this runs even with consumer import off.
 */

const REORDER_DAYS = 30
const customerGid = (id: unknown) => (id == null ? null : String(id).startsWith('gid://') ? String(id) : `gid://shopify/Customer/${id}`)

/** The lead of a Shopify customer: the open one, else the newest. */
async function leadBy(db: any, userId: string, field: 'shopify_customer_id' | 'shopify_company_id', id: string | null): Promise<any | null> {
  if (!id) return null
  const { data, error } = await db.from('b2b_leads').select('*').eq('user_id', userId).eq(field, id).is('duplicate_of', null)
    .order('created_at', { ascending: false }).limit(10)
  if (error) throw new Error(`lead: ${error.message}`)
  return data?.find((l: any) => !l.closed_at) ?? data?.[0] ?? null
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

export async function handleB2bOrder(db: any, userId: string, order: any): Promise<boolean> {
  const lead = await leadBy(db, userId, 'shopify_customer_id', customerGid(order?.customer?.id))
  if (!lead || order.id == null || order.test) return false
  const orderedAt = order.created_at ?? new Date().toISOString()
  // What they bought as a consumer, before they came to us as a business.
  if (new Date(orderedAt) < new Date(lead.submitted_at ?? lead.created_at)) return false

  const id = String(order.id)
  const total = Number(order.total_price ?? 0)
  const { data: row, error } = await db.from('b2b_orders').upsert(
    {
      user_id: userId, lead_id: lead.id, shopify_order_id: id, order_number: order.name ?? (order.order_number != null ? `#${order.order_number}` : null),
      total, currency: order.currency ?? null, ordered_at: orderedAt, ...(order.cancelled_at ? { cancelled_at: order.cancelled_at } : {}),
    },
    { onConflict: 'user_id,shopify_order_id' }
  ).select('*').single()
  if (error) throw new Error(`b2b order: ${error.message}`)

  if (row.cancelled_at) {
    await db.from('b2b_jobs').update({ status: 'cancelled', last_error: 'order cancelled' })
      .eq('lead_id', lead.id).in('status', ['held', 'pending']).like('kind', `%M10:${id}`)
    return true
  }
  // 0 € is the free kit. An unpaid order becomes one when the money is in.
  if (total <= 0 || order.financial_status !== 'paid' || !lead.verified_at) return true

  // Shopify sends an order many times; only the first "paid" counts it.
  const { data: counted } = await db.from('b2b_orders').update({ paid_at: new Date().toISOString() }).eq('id', row.id).is('paid_at', null).select('id')
  if (!counted?.length) return true

  const { data: all } = await db.from('b2b_orders').select('total').eq('lead_id', lead.id).not('paid_at', 'is', null).is('cancelled_at', null)
  const orders = (all ?? []).filter((o: any) => Number(o.total) > 0)
  if (lead.deal_id) {
    const value = orders.reduce((sum: number, o: any) => sum + Number(o.total), 0)
    await db.from('deals').update({ value }).eq('id', lead.deal_id).eq('user_id', userId)
  }
  const who = lead.business_name || 'A B2B lead'
  const kit = lead.segment === 'TIE' && orders.length === 1 ? `. Put their free kit in this parcel${lead.kit_products?.length ? `: ${lead.kit_products.join(', ')}` : ''}` : ''
  await notify(db, userId, 'success', `${who} ${orders.length === 1 ? 'placed their first order' : `ordered again (${orders.length} orders)`}: ${total.toFixed(2)} ${order.currency ?? 'EUR'}${kit}`, `/leads?id=${lead.id}`)

  const to = orders.length >= 2 ? 'activo' : 'primer_pedido'
  if (lead.closed_at || stageIndex(lead.stage) < stageIndex(to)) await moveLead(db, userId, lead, to)

  const config = await getB2bConfig(db, userId)
  await cancelReorder(db, lead.id, 'they ordered again')
  await enqueueJob(db, lead, `M10:${id}`, { runAfter: new Date(Date.now() + REORDER_DAYS * 86_400_000), held: !config.followups_enabled })
  return true
}

/**
 * A parcel left. For the free kit that is the "Kit enviado" step, with the
 * tracking the client is waiting for. For a normal order it is only noted:
 * Shopify already emails the client its own shipping notice.
 */
export async function handleB2bFulfillment(db: any, userId: string, f: any): Promise<boolean> {
  if (f?.order_id == null) return false
  const { data: order } = await db.from('b2b_orders').select('*').eq('user_id', userId).eq('shopify_order_id', String(f.order_id)).maybeSingle()
  if (!order || f.status === 'cancelled') return !!order
  const url = [f.tracking_url, ...(f.tracking_urls ?? [])].find((u) => typeof u === 'string' && /^https?:\/\/\S+$/.test(u)) ?? null
  const { error } = await db.from('b2b_orders')
    .update({ shipped_at: order.shipped_at ?? f.created_at ?? new Date().toISOString(), ...(url ? { tracking_url: url } : {}) }).eq('id', order.id)
  if (error) throw new Error(`b2b shipping: ${error.message}`)
  if (Number(order.total) > 0 || !url) return true

  const { data: lead } = await db.from('b2b_leads').select('*').eq('id', order.lead_id).maybeSingle()
  if (!lead?.verified_at || lead.closed_at || stageIndex(lead.stage) >= stageIndex('kit_enviado')) return true
  await db.from('b2b_leads').update({ tracking_url: url }).eq('id', lead.id)
  lead.tracking_url = url
  await moveLead(db, userId, lead, 'kit_enviado')
  return true
}

/* ------------------------------------------------------------------ */
/* Accounts                                                            */
/* ------------------------------------------------------------------ */

/** A person gave a company permission to order. */
export async function handleCompanyApproved(db: any, userId: string, payload: any): Promise<boolean> {
  const contact = payload?.company_contact ?? {}
  const lead =
    (await leadBy(db, userId, 'shopify_company_id', contact.company?.admin_graphql_api_id ?? null)) ??
    (await leadBy(db, userId, 'shopify_customer_id', customerGid(contact.customer_admin_graphql_api_id)))
  return lead ? accountApproved(db, userId, lead) : false
}

/**
 * Somebody asked for a wholesale account on the website. It becomes a lead
 * like any other, but nobody is messaged: the shop form does not carry the
 * permission to contact by WhatsApp that our own form has.
 */
export async function handleCompanyContact(db: any, userId: string, payload: any): Promise<boolean> {
  const { company_request_enabled } = await getB2bConfig(db, userId)
  if (!company_request_enabled) return false
  const companyId: string | null = payload?.company?.admin_graphql_api_id ?? null
  const customerId = customerGid(payload?.customer_admin_graphql_api_id)
  if (!companyId || !customerId) return false
  // The request we made ourselves a moment ago comes back as news.
  const external = String(payload.company.external_id ?? '')
  if (external.startsWith(companyExternalId(''))) return false
  if (await leadBy(db, userId, 'shopify_company_id', companyId)) return false

  const config = await getShopifyConfig(userId)
  if (!config) throw new Error('Shopify is not connected')
  const res = await adminGraphql<any>(
    config.store_domain, config.token,
    `query Person($customer: ID!, $company: ID!) {
      customer(id: $customer) { displayName email phone defaultAddress { phone zip } }
      company(id: $company) { name note locations(first: 1) { nodes { phone taxRegistrationId shippingAddress { address1 zip phone } } } }
    }`,
    { customer: customerId, company: companyId }
  )
  if (!res.ok) throw new Error(res.error)
  const person = res.data?.customer
  const place = res.data?.company?.locations?.nodes?.[0]
  const email = cleanEmail(person?.email)
  const phone = [person?.phone, place?.phone, place?.shippingAddress?.phone, person?.defaultAddress?.phone].map((p) => sanitizePhone(p)).find((p) => isValidPhone(p)) ?? null
  const name = person?.displayName && !person.displayName.includes('@') ? person.displayName : null
  const business = res.data?.company?.name ?? payload.company.name ?? null
  const contact = phone
    ? await findOrCreateContact(db, userId, phone, { name, email, locale: 'es', source: 'shopify' })
    : email ? await findOrCreateEmailContact(db, userId, email, { name, source: 'shopify' }) : null
  if (!contact) return false

  const facts = {
    shopify_customer_id: customerId, shopify_company_id: companyId,
    business_name: business, tax_id: place?.taxRegistrationId ?? null,
    address: place?.shippingAddress?.address1 ?? null, postal_code: /^\d{5}$/.test(place?.shippingAddress?.zip ?? '') ? place.shippingAddress.zip : null,
  }
  const { data: open } = await db.from('b2b_leads').select('*').eq('user_id', userId).eq('contact_id', contact.id)
    .is('closed_at', null).is('duplicate_of', null).limit(1).maybeSingle()
  if (open) {
    // Their own answers to us win; the shop only fills the gaps.
    const patch = Object.fromEntries(Object.entries(facts).filter(([k, v]) => v && !open[k]))
    const { error } = await db.from('b2b_leads').update(patch).eq('id', open.id)
    if (error) throw new Error(`lead: ${error.message}`)
    await notify(db, userId, 'info', `${open.business_name || business || 'A B2B lead'} asked for a wholesale account on the website. Approve it in Shopify when you are ready.`, `/leads?id=${open.id}`)
    return true
  }

  const { data: lead, error } = await db.from('b2b_leads')
    .insert({ user_id: userId, contact_id: contact.id, source: 'shopify', stage: 'nuevo', submitted_at: new Date().toISOString(), ...facts })
    .select('*').single()
  // Shopify sent the same news twice at once: the other one is saving it.
  if (error?.code === '23505') return true
  if (error) throw new Error(`lead: ${error.message}`)
  await attachDeal(db, lead, business || name || email || 'Solicitud web')
  await notify(db, userId, 'warning', `New wholesale account request on the website: ${business || name || email}. Nobody was messaged. Check it and approve it in Shopify.`, `/leads?id=${lead.id}`)
  return true
}
