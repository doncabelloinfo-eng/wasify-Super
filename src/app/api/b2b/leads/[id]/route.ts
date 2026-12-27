import { after } from 'next/server'
import { withAuth, jsonBody, badRequest, notFound } from '@/lib/api'
import { createServiceClient } from '@/lib/supabase/server'
import { getB2bConfig } from '@/lib/b2b/config'
import { isStageKey, SEGMENT_LABEL, trackingLink, type Segment } from '@/lib/b2b/facts'
import { spanishPostalCode } from '@/lib/b2b/form'
import { runDueJobs, runJob } from '@/lib/b2b/jobs'
import { refreshZone, setSegment, toShopify } from '@/lib/b2b/leads'
import { kitRule, offerOf } from '@/lib/b2b/offer'
import { openAccount, syncLead } from '@/lib/b2b/shopify'
import { moveLead } from '@/lib/b2b/stages'
import { factsOf, messageDone, toFlow } from '@/lib/workflows/engine'
import { library, nodeOfJob, templateNames, wordsOf } from '@/lib/workflows/message'
import { valuesFor } from '@/lib/workflows/vars'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

type Params = { params: Promise<{ id: string }> }

async function detail(supabase: any, id: string) {
  const { data: lead } = await supabase
    .from('b2b_leads').select('*, contacts:contact_id (id, name, phone, email, opt_in_status, is_blocked, chat_summary)').eq('id', id).maybeSingle()
  if (!lead) notFound('Lead not found')
  const [config, jobs, conversation, media, orders, shop, rows] = await Promise.all([
    getB2bConfig(supabase, lead.user_id),
    supabase.from('b2b_jobs').select('id, kind, status, run_after, last_error, updated_at, payload').eq('lead_id', id).order('created_at'),
    lead.contact_id ? supabase.from('conversations').select('id').eq('contact_id', lead.contact_id).maybeSingle() : { data: null },
    lead.verification_media?.length
      ? supabase.from('messages').select('id, media_url, content_type').in('media_url', lead.verification_media)
      : { data: [] },
    supabase.from('b2b_orders').select('id, shopify_order_id, order_number, total, currency, paid_at, cancelled_at, shipped_at, tracking_url, ordered_at')
      .eq('lead_id', id).order('ordered_at', { ascending: false }).limit(20),
    supabase.from('shopify_config').select('store_domain').maybeSingle(),
    supabase.from('flows').select('*, flow_nodes (node_key, node_type, position, config)').order('created_at'),
  ])
  const offer = offerOf(config)
  const flows = (rows.data ?? []).map(toFlow)
  const names = templateNames(flows)
  const [templates, facts] = await Promise.all([
    names.length ? supabase.from('message_templates').select('name, status, language, body_text, vars').in('name', names) : { data: [] },
    lead.contact_id ? factsOf(supabase, lead, lead.contact_id, offer) : null,
  ])
  const texts = library(templates.data)
  return {
    lead,
    offer, facts,
    // What the move box needs to say who gets what at the next stage.
    flows: flows.filter((f: any) => f.status !== 'draft' && f.trigger_type === 'stage').map(({ user_id: _owner, ...f }: any) => f),
    templates: templates.data ?? [],
    conversation_id: conversation.data?.id ?? null,
    media: media.data ?? [],
    orders: orders.data ?? [],
    admin_url: shop.data?.store_domain ? `https://admin.shopify.com/store/${shop.data.store_domain.replace('.myshopify.com', '')}` : null,
    jobs: (jobs.data ?? []).map((j: any) => {
      const node = /^(CAPI:|SHOPIFY)/.test(j.kind) ? null : nodeOfJob(j, flows, lead.segment)
      const words = node && wordsOf(node, texts, valuesFor(lead, lead.contacts?.name, offer))
      const flow = flows.find((f: any) => f.id === j.payload?.flow_id)
      return { ...j, payload: undefined, title: j.payload?.title ?? null, flow: flow ? { id: flow.id, name: flow.name } : null, text: words?.text ?? null }
    }),
  }
}

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(({ supabase }) => detail(supabase, id))
}

const TEXT_FIELDS = ['business_name', 'link', 'provinces', 'sales_points', 'address', 'city', 'tax_id', 'verification_note']

/** Correct the details of a lead by hand. */
export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase }) => {
    const body = await jsonBody<any>(request)
    const { data: lead } = await supabase.from('b2b_leads').select('*').eq('id', id).maybeSingle()
    if (!lead) notFound('Lead not found')

    const patch: Record<string, unknown> = {}
    for (const k of TEXT_FIELDS) if (k in body) patch[k] = String(body[k] ?? '').trim() || null
    if ('postal_code' in body) {
      const cp = body.postal_code ? spanishPostalCode(String(body.postal_code)) : null
      if (body.postal_code && !cp) badRequest('That is not a Spanish postal code')
      patch.postal_code = cp
    }
    if ('tracking_url' in body) {
      const url = trackingLink(body.tracking_url)
      if (!url && String(body.tracking_url ?? '').trim()) badRequest('That is not a tracking link or a Correos number')
      patch.tracking_url = url
    }
    if ('kit_products' in body) {
      if (!Array.isArray(body.kit_products)) badRequest('Kit products must be a list')
      patch.kit_products = body.kit_products.map((p: unknown) => String(p).trim()).filter(Boolean).slice(0, 5)
    }
    if (Object.keys(patch).length) {
      const { error } = await supabase.from('b2b_leads').update(patch).eq('id', id)
      if (error) badRequest(error.message)
      Object.assign(lead, patch)
    }
    if (body.segment) {
      if (!(body.segment in SEGMENT_LABEL)) badRequest('Unknown type of business')
      if (body.segment !== lead.segment) await setSegment(supabase, lead, body.segment as Segment)
    }
    if (patch.postal_code) await refreshZone(supabase, lead)
    // Not the kit list or the tracking link: those stay with us.
    if (body.segment || Object.keys(patch).some((k) => !['tracking_url', 'kit_products', 'verification_note'].includes(k))) {
      after(() => toShopify(createServiceClient(), lead))
    }
    return detail(supabase, id)
  })
}

/** The buttons: everything here is a decision only a person takes. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ action: string; stage?: string; job_id?: string; tracking_url?: string; silent?: boolean }>(request)
    const { data: lead } = await supabase.from('b2b_leads').select('*').eq('id', id).maybeSingle()
    if (!lead) notFound('Lead not found')
    // Queue and Shopify work run with the server's own access, scoped by
    // the row RLS has just let this user read.
    const db = createServiceClient()
    let message: string | undefined

    switch (body.action) {
      case 'move': {
        if (!isStageKey(body.stage)) badRequest('Unknown stage')
        if (body.stage === 'kit_enviado') {
          const rule = kitRule(offerOf(await getB2bConfig(db, userId)), lead.segment)
          if (rule === 'none') badRequest('This type of business gets no free kit. Change it in Settings, Offer.')
          if (rule === 'with_first_order') badRequest('This type of business gets the kit inside its first order')
          if (!lead.verified_at) badRequest('Verify the business first — a kit never goes out before that')
          const url = trackingLink(body.tracking_url ?? lead.tracking_url)
          if (!url) badRequest('Paste the tracking link of the kit first')
          if (url !== lead.tracking_url) await db.from('b2b_leads').update({ tracking_url: url }).eq('id', id)
          lead.tracking_url = url
        }
        await moveLead(db, userId, lead, body.stage as any, { silent: body.silent === true })
        await runDueJobs(db, { leadId: id })
        break
      }
      case 'cancel': {
        const { data: stopped } = await db.from('b2b_jobs').update({ status: 'cancelled', last_error: 'cancelled by hand' })
          .eq('id', body.job_id ?? '').eq('lead_id', id).in('status', ['held', 'pending', 'failed']).select('*')
        if (!stopped?.length) badRequest('That message was already sent or cancelled')
        await messageDone(db, stopped[0], { sent: false, reason: 'cancelled by hand', why: 'cancelled' })
        break
      }
      case 'send': {
        const { data: job } = await db.from('b2b_jobs').select('*').eq('id', body.job_id ?? '').eq('lead_id', id).maybeSingle()
        if (!job) notFound('That message no longer exists')
        // Back to pending first: runJob only takes pending rows, so a double
        // click finds nothing the second time.
        const { data: ready } = await db.from('b2b_jobs')
          // The yes stays on it, for when it has to wait for the morning or a second try.
          .update({ status: 'pending', run_after: new Date().toISOString(), ...(job.payload ? { payload: { ...job.payload, ok: true } } : {}) })
          .eq('id', job.id).in('status', ['held', 'pending', 'failed']).select('*')
        if (!ready?.length) badRequest('That message was already sent or cancelled')
        const outcome = await runJob(db, ready[0])
        if (outcome?.result === 'cancel') badRequest(`Not sent: ${outcome.reason}`)
        if (outcome?.result === 'retry' || outcome?.result === 'fail') badRequest(`Not sent: ${outcome.error}`)
        if (outcome?.result === 'later') message = 'It is outside 09:00–20:00 in Spain. It goes out in the morning.'
        break
      }
      case 'zone':
        await refreshZone(db, lead)
        break
      case 'company': {
        const res = await syncLead(db, lead)
        if (!res.ok) badRequest(res.error)
        // Done by hand: a queued or failed automatic try has nothing left to do.
        await db.from('b2b_jobs').update({ status: 'done', last_error: null }).eq('lead_id', id).eq('kind', 'SHOPIFY_REQUEST').in('status', ['pending', 'held', 'failed', 'cancelled'])
        message = res.warning ? `Saved in Shopify, but ${res.warning}`
          : res.existing ? 'They already had a company in Shopify. The lead is linked to it.'
          : res.companyId ? 'Customer and company are up to date in Shopify.' : 'Customer saved in Shopify. The company follows when you have their email.'
        break
      }
      case 'approve': {
        const res = await openAccount(db, lead)
        if (!res.ok) badRequest(res.error)
        await runDueJobs(db, { leadId: id })
        message = 'Account open. They can order at wholesale prices now.'
        break
      }
      default:
        badRequest('Unknown action')
    }
    return { ...(await detail(supabase, id)), ...(message ? { message } : {}) }
  })
}
