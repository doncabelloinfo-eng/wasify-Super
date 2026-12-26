import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { findOrCreateContact } from '@/lib/contacts'
import { isValidPhone, sanitizePhone } from '@/lib/phone'
import { previewDefinition } from '@/lib/engines/segments'
import type { SegmentDefinition } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50
const MAX_PAGE = 500 // the export
const AT_ONCE = 100 // ids that fit in one request address

/** An arbitrary sort param would reach PostgREST as a column name and 400. */
const SORTABLE = new Set([
  'created_at', 'name', 'phone', 'email', 'last_order_at',
  'lifetime_spent', 'orders_count', 'avg_order_value', 'rfm_segment',
])

export async function GET(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') ?? '').trim()
    const page = Math.max(0, Number(url.searchParams.get('page') ?? 0))
    const size = Math.min(MAX_PAGE, Math.max(1, Number(url.searchParams.get('size')) || PAGE_SIZE))
    const segmentId = url.searchParams.get('segment')
    const tagId = url.searchParams.get('tag')
    const sortParam = url.searchParams.get('sort') ?? 'created_at'
    const sort = SORTABLE.has(sortParam) ? sortParam : 'created_at'
    const dir = url.searchParams.get('dir') === 'asc'

    // Filtering used to collect the matching contact ids first and pass them
    // back through .in('id', [...]) — a tag on 800 contacts made a ~30 KB
    // request URL, which the API rejects outright ("Bad Request"). Inner-join
    // embeds filter on the server instead, so the URL stays the same size no
    // matter how many contacts carry the tag.
    const embeds = ['contact_tags(tag_id, tags:tag_id (id, name, color))']
    if (tagId) embeds.push('tag_filter:contact_tags!inner(tag_id)')
    if (segmentId) embeds.push('seg_filter:segment_members!inner(segment_id)')

    let query = supabase
      .from('contacts')
      .select(`*, ${embeds.join(', ')}`, { count: 'exact' })
      .order(sort, { ascending: dir })
      .order('id')
      .range(page * size, page * size + size - 1)

    if (tagId) query = query.eq('tag_filter.tag_id', tagId)
    if (segmentId) query = query.eq('seg_filter.segment_id', segmentId)

    if (q) {
      const digits = sanitizePhone(q)
      const clauses = [`name.ilike.%${q}%`, `email.ilike.%${q}%`, `company.ilike.%${q}%`]
      if (digits.length >= 3) clauses.push(`phone.ilike.%${digits}%`)
      query = query.or(clauses.join(','))
    }

    const { data, error, count } = await query
    if (error) badRequest(error.message)

    const ids = (data ?? []).map((c: any) => c.id as string)
    const parts = Array.from({ length: Math.ceil(ids.length / AT_ONCE) }, (_, i) => ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE))
    const [shopify, ...found] = await Promise.all([
      supabase.from('shopify_config').select('consumer_import_enabled').eq('user_id', userId).maybeSingle(),
      ...parts.map((part) => supabase.from('b2b_leads').select('id, contact_id, business_name, segment, stage, created_at').in('contact_id', part).order('created_at')),
    ])
    // Newest last, so it wins when somebody filled in the form twice.
    const leads = new Map(found.flatMap((r: any) => r.data ?? []).map((l: any) => [l.contact_id, l]))

    return {
      shop: !!shopify.data && (shopify.data as any).consumer_import_enabled !== false,
      // The filter embeds did their job in the WHERE clause — they are not
      // part of the contact the page renders.
      contacts: (data ?? []).map(({ tag_filter, seg_filter, ...c }: any) => ({
        ...c,
        lead: leads.get(c.id) ?? null,
        tags: (c.contact_tags ?? []).map((l: any) => l.tags).filter(Boolean),
      })),
      total: count ?? 0,
      page,
      pageSize: size,
    }
  })
}

export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{
      phone: string
      name?: string
      email?: string
      company?: string
      country?: string
      city?: string
      locale?: string
      tag_ids?: string[]
    }>(request)

    const phone = sanitizePhone(body.phone)
    if (!isValidPhone(phone)) {
      badRequest('Enter a valid international phone number, e.g. +34 600 123 456')
    }

    // Same matcher the webhook uses — a "new" contact that already exists is merged.
    const contact = await findOrCreateContact(supabase, userId, phone, {
      name: body.name ?? null,
      email: body.email ?? null,
      country: body.country ?? null,
      city: body.city ?? null,
      locale: body.locale ?? null,
      source: 'manual',
    })

    if (!contact) badRequest('Could not save the contact')

    if (body.company) await supabase.from('contacts').update({ company: body.company }).eq('id', contact.id)

    for (const tagId of body.tag_ids ?? []) {
      await supabase
        .from('contact_tags')
        .upsert({ user_id: userId, contact_id: contact.id, tag_id: tagId }, { onConflict: 'contact_id,tag_id' })
    }

    const { data } = await supabase.from('contacts').select('*').eq('id', contact.id).single()
    return { contact: data, merged: !contact.created }
  })
}
