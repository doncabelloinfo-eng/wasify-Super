import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { findContactByEmail, findOrCreateContact, findOrCreateConversation, findOrCreateEmailContact } from '@/lib/contacts'
import { cleanEmail } from '@/lib/email/text'
import { sanitizePhone, isValidPhone } from '@/lib/phone'
import { UNREAD_ROWS } from '@/lib/window'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const FIELDS =
  'id, contact_id, status, assigned_to, labels, last_message_text, last_message_at, last_inbound_at, unread_count, email_last_text, email_last_at, email_last_inbound_at, email_unread, contacts:contact_id (id, name, phone, email, rfm_segment, locale, opt_in_status, is_blocked)'

/** Conversation list for the inbox left pane. WhatsApp and email each have their own. */
export async function GET(request: Request) {
  return withAuth(async ({ supabase }) => {
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') ?? '').trim()
    const filter = url.searchParams.get('filter') ?? 'all'
    const limit = Math.min(200, Number(url.searchParams.get('limit') ?? 100))
    const email = url.searchParams.get('channel') === 'email'
    /** A chat that must be in the answer: one just opened, or older than the list. */
    const keep = url.searchParams.get('with')

    let query = supabase
      .from('conversations')
      .select(FIELDS)
      .order(email ? 'email_last_at' : 'last_message_at', { ascending: false, nullsFirst: false })
      .limit(limit)
    if (email) query = query.not('email_last_at', 'is', null)
    // A chat with nothing in it yet is a WhatsApp chat waiting for its first message.
    else query = query.or('last_message_at.not.is.null,email_last_at.is.null')

    if (filter === 'open' || filter === 'pending' || filter === 'closed') {
      query = query.eq('status', filter)
    } else if (filter === 'unassigned') {
      query = query.is('assigned_to', null)
    }

    const [{ data, error }, waiting] = await Promise.all([
      query,
      supabase.from('conversations').select('unread_count, email_unread').or(UNREAD_ROWS).limit(1000),
    ])
    if (error) badRequest(error.message)

    let rows: any[] = (data ?? []).filter((r: any) => email || r.contacts?.phone || r.last_message_at)
    if (keep && /^[0-9a-f-]{36}$/i.test(keep) && !rows.some((r) => r.id === keep)) {
      const { data: one } = await supabase.from('conversations').select(FIELDS).eq('id', keep).maybeSingle()
      if (one) rows = [one, ...rows]
    }

    // Free-text search runs in JS so it can span contact fields and preview text.
    if (q) {
      const needle = q.toLowerCase()
      const digits = sanitizePhone(q)
      rows = rows.filter((r: any) => {
        const c = r.contacts
        return (
          c?.name?.toLowerCase().includes(needle) ||
          (digits && c?.phone?.includes(digits)) ||
          c?.email?.toLowerCase().includes(needle) ||
          (email ? r.email_last_text : r.last_message_text)?.toLowerCase().includes(needle)
        )
      })
    }

    await addWork(supabase, rows, email ? 'email' : 'whatsapp')
    const sum = (field: string) => (waiting.data ?? []).reduce((n: number, r: any) => n + (r[field] ?? 0), 0)
    return { conversations: rows, unread: { whatsapp: sum('unread_count'), email: sum('email_unread') } }
  })
}

/** What the team has to do in each chat, and which business it is. */
async function addWork(supabase: any, rows: any[], channel: 'whatsapp' | 'email') {
  const ids = [...new Set(rows.map((r) => r.contact_id).filter(Boolean))]
  // Ids travel in the address of the request, which has a maximum length.
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100))
  const [drafts, handoffs, ...leadParts] = await Promise.all([
    supabase.from('ai_replies').select('conversation_id').eq('status', 'draft').eq('channel', channel).limit(1000),
    supabase.from('chatbot_handoffs').select('conversation_id').is('resolved_at', null).not('summary', 'is', null).limit(1000),
    ...parts.map((part) => supabase.from('b2b_leads')
      .select('id, contact_id, business_name, stage, verification, verified_at, closed_at')
      .in('contact_id', part).is('duplicate_of', null).order('created_at', { ascending: false })),
  ])
  const has = (res: any) => new Set((res.data ?? []).map((r: any) => r.conversation_id))
  const drafted = has(drafts)
  const waiting = has(handoffs)
  const leads = leadParts.flatMap((p: any) => p.data ?? [])
  for (const r of rows) {
    const own = leads.filter((l: any) => l.contact_id === r.contact_id)
    const lead = own.find((l: any) => !l.closed_at) ?? own[0] ?? null
    r.lead = lead && { id: lead.id, business_name: lead.business_name, stage: lead.stage }
    r.needs = waiting.has(r.id) ? 'person'
      : drafted.has(r.id) ? 'draft'
      : lead && lead.verification === 'requested' && !lead.closed_at && !lead.verified_at ? 'verify' : null
  }
}

/** Start a new chat: resolve or create the contact, then its conversation. */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ phone?: string; email?: string; contact_id?: string; name?: string }>(request)

    let contactId = body.contact_id

    if (!contactId && body.email !== undefined) {
      const email = cleanEmail(body.email)
      if (!email) badRequest('Enter a valid email address')
      const contact = (await findContactByEmail(supabase, userId, email)) ??
        (await findOrCreateEmailContact(supabase, userId, email, { name: body.name?.trim() || null, source: 'manual' }))
      contactId = contact.id
    }

    if (!contactId) {
      const phone = sanitizePhone(body.phone ?? '')
      if (!isValidPhone(phone)) {
        badRequest('Enter a valid phone number in international format, e.g. +34 600 123 456')
      }
      // Same matcher the webhook uses, so a later reply lands in this thread.
      const contact = await findOrCreateContact(supabase, userId, phone, {
        name: body.name ?? null,
        source: 'manual',
      })
      if (!contact) badRequest('Could not create the contact')
      contactId = contact.id
    }

    const conversationId = await findOrCreateConversation(supabase, userId, contactId!)
    if (!conversationId) badRequest('Could not open a conversation')

    return { conversation_id: conversationId, contact_id: contactId }
  })
}
