import { badRequest, HttpError, jsonBody, notFound, withAuth } from '@/lib/api'
import { COMPANY_QUERY, toCompany, toOrder, withOwnOrders } from '@/lib/b2b/companies'
import { findOrCreateContact, findOrCreateConversation, findOrCreateEmailContact } from '@/lib/contacts'
import { adminGraphql, getShopifyConfig } from '@/lib/shopify/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

async function read(userId: string, id: string) {
  if (!/^\d+$/.test(id)) notFound('Company not found')
  const config = await getShopifyConfig(userId)
  if (!config) badRequest('Shopify is not connected')
  const res = await adminGraphql<any>(config.store_domain, config.token, COMPANY_QUERY, { id: `gid://shopify/Company/${id}` })
  if (!res.ok) throw new HttpError(502, `Shopify did not give the company: ${res.error}`)
  if (!res.data?.company) notFound('This company is no longer in Shopify')
  return { node: res.data.company, store: config.store_domain }
}

/** One company with its address and its orders. */
export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const [{ node, store }, { data: lead }] = await Promise.all([
      read(userId, id),
      supabase.from('b2b_leads').select('id, segment, stage').eq('shopify_company_id', `gid://shopify/Company/${id}`)
        .is('duplicate_of', null).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    const { data: own } = lead
      ? await supabase.from('b2b_orders').select('shopify_order_id, order_number, total, currency, paid_at, cancelled_at, shipped_at, tracking_url, ordered_at')
          .eq('lead_id', lead.id).order('ordered_at', { ascending: false }).limit(50)
      : { data: [] }
    const company = toCompany(node)
    const place = node.locations?.nodes?.[0]
    return {
      company: { ...company, segment: lead?.segment ?? company.segment, lead: lead ? { id: lead.id, stage: lead.stage } : null },
      address: [place?.shippingAddress?.address1, place?.shippingAddress?.address2, [place?.shippingAddress?.zip, place?.shippingAddress?.city].filter(Boolean).join(' '), place?.shippingAddress?.province]
        .map((x) => x?.trim()).filter(Boolean).join(', ') || null,
      tax_id: place?.taxSettings?.taxRegistrationId ?? null,
      orders: withOwnOrders((node.orders?.nodes ?? []).map(toOrder), own ?? []),
      older: company.orders > (node.orders?.nodes?.length ?? 0),
      admin_url: `https://admin.shopify.com/store/${store.replace('.myshopify.com', '')}`,
    }
  })
}

/** Open the chat with a company, so a person can write to them. Nothing is sent. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const { channel } = await jsonBody<{ channel?: string }>(request)
    const { email, phone, person, name, customer_id } = toCompany((await read(userId, id)).node)
    if (channel === 'email' ? !email : !phone) badRequest(channel === 'email' ? 'This company has no email in Shopify' : 'This company has no phone number in Shopify')

    const { data: lead } = await supabase.from('b2b_leads').select('contact_id').eq('shopify_company_id', `gid://shopify/Company/${id}`)
      .is('duplicate_of', null).not('contact_id', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
    const contactId = lead?.contact_id ?? (phone
      ? await findOrCreateContact(supabase, userId, phone, { name: person ?? name, email, locale: 'es', source: 'shopify', shopify_customer_id: customer_id?.split('/').pop() })
      : await findOrCreateEmailContact(supabase, userId, email!, { name: person ?? name, source: 'shopify' }))?.id
    const conversationId = contactId && (await findOrCreateConversation(supabase, userId, contactId))
    if (!conversationId) badRequest('Could not open the chat')
    return { conversation_id: conversationId }
  })
}
