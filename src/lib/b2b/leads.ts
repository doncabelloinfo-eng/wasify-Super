import { findOrCreateContact, findOrCreateEmailContact, isSuppressed, logActivity, notify } from '@/lib/contacts'
import { cleanEmail } from '@/lib/email/text'
import { graphFetch } from '@/lib/whatsapp/graph'
import { getB2bConfig, secretOf, type B2bConfig } from './config'
import { SEGMENT_LABEL, type Segment } from './facts'
import { parseMetaLead, type MetaLead } from './form'
import { alertOwner } from './handoff'
import { contactReplied, leadCorrected, leadNews, stopLead } from '@/lib/workflows/engine'
import { canEmailLead, enqueueJob, repeatJob, runDueJobs } from './jobs'
import { checkZone } from './shopify'
import { ensureB2bPipeline, moveLead } from './stages'

export const LEAD_FIELDS =
  'id,created_time,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,field_data,custom_disclaimer_responses'

/** Meta sends "2026-12-26T10:00:00+0000" from the API and seconds elsewhere. */
function submittedAt(v: string | number | undefined): string {
  const d = typeof v === 'number' || /^\d+$/.test(String(v ?? '')) ? new Date(Number(v) * 1000) : new Date(String(v ?? ''))
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
}

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

const TAG_COLOR: Record<string, string> = { SAL: '#7C3AED', TIE: '#2563EB', DIS: '#B45309', 'area-taken': '#DC2626' }

export async function addTag(db: any, userId: string, contactId: string, name: string) {
  const { data: tag, error } = await db
    .from('tags')
    .upsert({ user_id: userId, name, color: TAG_COLOR[name] ?? '#16A34A' }, { onConflict: 'user_id,name' })
    .select('id')
    .single()
  if (error) throw new Error(`tag ${name}: ${error.message}`)
  await db.from('contact_tags').upsert(
    { user_id: userId, contact_id: contactId, tag_id: tag.id },
    { onConflict: 'contact_id,tag_id', ignoreDuplicates: true }
  )
}

async function removeTag(db: any, userId: string, contactId: string, name: string) {
  const { data: tag } = await db.from('tags').select('id').eq('user_id', userId).eq('name', name).maybeSingle()
  if (tag) await db.from('contact_tags').delete().eq('contact_id', contactId).eq('tag_id', tag.id)
}

/** One segment tag at a time, or a report per segment would count them twice. */
export async function setSegment(db: any, lead: any, segment: Segment) {
  if (lead.contact_id) {
    for (const other of Object.keys(SEGMENT_LABEL)) {
      if (other !== segment) await removeTag(db, lead.user_id, lead.contact_id, other)
    }
    await addTag(db, lead.user_id, lead.contact_id, segment)
  }
  await db.from('b2b_leads').update({ segment }).eq('id', lead.id)
  lead.segment = segment
  await leadCorrected(db, lead)
}

/** The map place, for salons and shops only. Distributors are never listed. */
export async function refreshZone(db: any, lead: any) {
  if (lead.segment === 'DIS' || !lead.postal_code) return lead.zone_status
  const zone = await checkZone(lead.user_id, lead.postal_code)
  const changed = zone !== lead.zone_status
  if (changed) {
    await db.from('b2b_leads').update({ zone_status: zone }).eq('id', lead.id)
    lead.zone_status = zone
  }
  if (lead.contact_id && zone === 'taken') await addTag(db, lead.user_id, lead.contact_id, 'area-taken')
  if (lead.contact_id && zone === 'free') await removeTag(db, lead.user_id, lead.contact_id, 'area-taken')
  if (changed) await leadCorrected(db, lead)
  return zone
}

/* ------------------------------------------------------------------ */
/* Creating a lead                                                     */
/* ------------------------------------------------------------------ */

/**
 * Save one Meta lead and start its journey. Safe to call twice with the same
 * lead: the unique Meta ID decides, not timing.
 */
export async function saveMetaLead(
  db: any,
  config: B2bConfig,
  lead: MetaLead
): Promise<{ status: 'created' | 'exists'; id?: string }> {
  const userId = config.user_id
  const p = parseMetaLead(lead, config.lead_form_boxes)

  const { data: inserted, error } = await db
    .from('b2b_leads')
    .insert({
      user_id: userId,
      source: 'meta_form',
      is_test: p.isTest,
      meta_lead_id: String(lead.id),
      form_id: lead.form_id ?? null,
      form_name: config.lead_form_name,
      campaign_id: lead.campaign_id ?? null,
      campaign_name: lead.campaign_name ?? null,
      adset_id: lead.adset_id ?? null,
      adset_name: lead.adset_name ?? null,
      ad_id: lead.ad_id ?? null,
      ad_name: lead.ad_name ?? null,
      submitted_at: submittedAt(lead.created_time),
      raw_answers: lead.field_data ?? [],
      consent: p.consent,
      call_consent: p.callConsent,
      consent_answers: lead.custom_disclaimer_responses ?? [],
      segment: p.segment,
      business_type: p.businessType,
      business_name: p.businessName,
      postal_code: p.postalCode,
      link: p.link,
      provinces: p.provinces,
      sales_points: p.salesPoints,
      address: p.address,
      city: p.city,
      tax_id: p.taxId,
    })
    .select('*')
    .single()

  let row = inserted
  if (error) {
    if (error.code !== '23505') throw new Error(`lead ${lead.id}: ${error.message}`)
    const { data: existing } = await db
      .from('b2b_leads').select('*').eq('user_id', userId).eq('meta_lead_id', String(lead.id)).maybeSingle()
    // Normally a repeat delivery. But a first run that died halfway left a row
    // with nothing attached; give that one a minute, then finish it.
    const abandoned =
      existing && !existing.deal_id && !existing.duplicate_of && !existing.is_test && !existing.cleaned_at &&
      Date.now() - new Date(existing.created_at).getTime() > 60_000
    if (!abandoned) return { status: 'exists', id: existing?.id }
    row = existing
  }

  await startLead(db, config, row, p)
  return { status: 'created', id: row.id }
}

async function startLead(db: any, config: B2bConfig, lead: any, p: ReturnType<typeof parseMetaLead>) {
  const userId = config.user_id
  const who = lead.business_name || p.name || 'New lead'
  const link = `/leads?id=${lead.id}`

  if (lead.is_test) {
    await notify(db, userId, 'success', `Meta test lead arrived from "${lead.form_name ?? 'form'}". Nobody was messaged.`, link)
    return
  }

  const email = cleanEmail(p.email)
  if (p.phone || email) {
    const contact = p.phone
      ? await findOrCreateContact(db, userId, p.phone, { name: p.name, email, locale: 'es', country: 'ES', source: 'meta_lead' })
      : await findOrCreateEmailContact(db, userId, email!, { name: p.name, source: 'meta_lead' })
    if (!contact) throw new Error('the contact could not be saved')

    const { data: saved } = await db.from('contacts').select('company, postcode').eq('id', contact.id).maybeSingle()
    const patch: Record<string, unknown> = {}
    if (!saved?.company && p.businessName) patch.company = p.businessName
    if (!saved?.postcode && p.postalCode) patch.postcode = p.postalCode
    if (Object.keys(patch).length) await db.from('contacts').update(patch).eq('id', contact.id)

    // The same person sending the form again: keep the answers, start nothing.
    const { data: open } = await db
      .from('b2b_leads').select('*').eq('user_id', userId).eq('contact_id', contact.id)
      .is('closed_at', null).is('duplicate_of', null).neq('id', lead.id).limit(1).maybeSingle()
    if (open) {
      await db.from('b2b_leads').update({ contact_id: contact.id, duplicate_of: open.id }).eq('id', lead.id)
      const fill: Record<string, unknown> = {}
      // A tick given later counts; an empty box later takes nothing back.
      for (const k of ['business_name', 'business_type', 'postal_code', 'link', 'provinces', 'sales_points', 'address', 'city', 'tax_id', 'consent', 'call_consent']) {
        if (!open[k] && lead[k]) fill[k] = lead[k]
      }
      if (Object.keys(fill).length) await db.from('b2b_leads').update(fill).eq('id', open.id)
      if (!open.segment && lead.segment) await setSegment(db, open, lead.segment)
      await toShopify(db, { ...open, ...fill })
      await recordConsent(db, config, lead, contact)
      await notify(db, userId, 'info', `${who} sent the form again. It was added to the lead you already have.`, `/leads?id=${open.id}`)
      return
    }

    const { error } = await db.from('b2b_leads').update({ contact_id: contact.id }).eq('id', lead.id)
    if (error) throw new Error(`lead contact: ${error.message}`)
    lead.contact_id = contact.id
    await recordConsent(db, config, lead, contact)
  }

  if (p.notALead) {
    await attachDeal(db, lead, who)
    await moveLead(db, userId, lead, 'no_cualificado')
    return
  }

  if (lead.segment) await setSegment(db, lead, lead.segment)
  await attachDeal(db, lead, who)
  await refreshZone(db, lead)
  if (config.capi_enabled) await enqueueJob(db, lead, 'CAPI:nuevo')

  await logActivity(db, userId, {
    kind: 'message',
    title: `New B2B lead: ${who}`,
    detail: [lead.segment && SEGMENT_LABEL[lead.segment as Segment], lead.postal_code, lead.campaign_name].filter(Boolean).join(' · '),
    contactId: lead.contact_id ?? undefined,
  })

  // The first message goes before the alert, so an alert that is slow or
  // fails cannot eat into the one minute.
  const { data: saved } = lead.contact_id ? await db.from('contacts').select('phone, email').eq('id', lead.contact_id).maybeSingle() : { data: null }
  let note = ''
  if (!lead.consent) note = 'The permission for WhatsApp and email was not found in the form, so nothing was sent.'
  else if (!saved?.phone && !(await canEmailLead(db, lead, saved?.email))) {
    note = saved?.email ? 'No valid phone number. Contact them by email.' : 'No valid phone number and no email.'
  } else if (saved?.phone && (await isSuppressed(db, userId, saved.phone))) note = 'This number said STOP before, so nothing was sent.'
  else {
    const started = await leadNews(db, lead, { type: 'lead_created' })
    const { data: waiting } = await db.from('b2b_jobs').select('id').eq('lead_id', lead.id).eq('status', 'held').limit(1)
    if (!started) note = 'No workflow is on for new leads, so nothing was sent.'
    else if (waiting?.length) note = 'The first message waits for you: open the lead and press Send now.'
    else if (!saved?.phone) note = 'No valid phone number, so the messages go by email.'
  }
  await runDueJobs(db, { leadId: lead.id })
  // After the message on purpose: Shopify may be slow, the lead is waiting.
  await toShopify(db, lead)

  if (lead.segment === 'DIS') {
    await db.from('deals')
      .update({ next_action: `${lead.call_consent ? 'Call' : 'Write to'} ${who}`, next_action_at: new Date().toISOString() })
      .eq('id', lead.deal_id)
    await alertOwner(db, userId, {
      who, reason: lead.call_consent ? 'distributor lead, call them' : 'distributor lead, write to them: they did not agree to calls',
      summary: [lead.sales_points && `Points of sale: ${lead.sales_points}`, lead.provinces && `Area: ${lead.provinces}`, note].filter(Boolean).join('. '),
      link, urgent: true,
    })
  } else {
    await notify(db, userId, note ? 'warning' : 'success', `New B2B lead: ${who}${lead.segment ? ` (${SEGMENT_LABEL[lead.segment as Segment]})` : ''}. ${note}`.trim(), link)
  }
}

/**
 * Bring Shopify up to date with a lead: customer, address, NIF and company.
 * Called whenever a detail is new or was corrected, so what the form did not
 * ask arrives there as soon as the chat brings it. Without an email there is
 * a customer only: Shopify makes no company contact without one.
 */
export async function toShopify(db: any, lead: any) {
  if (lead.is_test || lead.duplicate_of || lead.cleaned_at || !lead.contact_id || !(lead.business_name || lead.segment)) return
  // Not a business, or over before it reached the store.
  if (lead.stage === 'no_cualificado' || (lead.closed_at && !lead.shopify_customer_id)) return
  try {
    if (!(await getB2bConfig(db, lead.user_id)).company_request_enabled) return
    await repeatJob(db, lead, 'SHOPIFY_REQUEST')
    await runDueJobs(db, { leadId: lead.id })
  } catch (e) {
    // The lead and its message matter more; the button in the lead is still there.
    console.error('[leads] not sent to Shopify', e)
  }
}

/** Somebody corrected the name, email or phone of a contact. */
export async function contactToShopify(db: any, userId: string, contactId: string) {
  const lead = await leadForContact(db, userId, contactId)
  if (lead) await toShopify(db, lead)
}

async function recordConsent(db: any, config: B2bConfig, lead: any, contact: { id: string; phone: string }) {
  // Permission to answer THIS request. It is not a marketing opt-in, so
  // contacts.opt_in_status is deliberately left alone. Each permission is a
  // record of its own, with the words that stood next to its box.
  const given = config.lead_form_boxes.filter((b) => (b.use === 'contact' && lead.consent) || (b.use === 'call' && lead.call_consent))
  if (!given.length) return
  const { error } = await db.from('consent_events').insert(given.map((b) => ({
    user_id: lead.user_id,
    contact_id: contact.id,
    event: b.use === 'call' ? 'lead_calls' : 'lead_contact',
    source: `Meta form ${lead.form_name ?? ''}`.trim(),
    detail: `Meta lead ${lead.meta_lead_id}, ${lead.submitted_at}`,
    consent_text: b.text,
    phone: contact.phone,
  })))
  if (error) console.error('[leads] consent not recorded', error.message)
}

export async function attachDeal(db: any, lead: any, title: string) {
  if (lead.deal_id) return
  const { pipelineId, stages } = await ensureB2bPipeline(db, lead.user_id)
  const { data, error } = await db
    .from('deals')
    .insert({
      user_id: lead.user_id, pipeline_id: pipelineId, stage_id: stages[lead.stage as keyof typeof stages],
      contact_id: lead.contact_id, title, value: 0,
    })
    .select('id')
    .single()
  if (error) throw new Error(`deal: ${error.message}`)
  await db.from('b2b_leads').update({ deal_id: data.id }).eq('id', lead.id)
  lead.deal_id = data.id
}

/** The open lead of a contact, or the newest one that only went quiet. */
export async function leadForContact(db: any, userId: string, contactId: string): Promise<any | null> {
  const { data } = await db
    .from('b2b_leads').select('*').eq('user_id', userId).eq('contact_id', contactId).is('duplicate_of', null)
    .order('created_at', { ascending: false }).limit(10)
  const rows = data ?? []
  return rows.find((l: any) => !l.closed_at) ?? rows.find((l: any) => l.stage === 'sin_respuesta') ?? rows[0] ?? null
}

/** Someone who wrote to us without filling in a form. */
export async function ensureLeadForContact(
  db: any,
  userId: string,
  contact: { id: string; name?: string | null; phone?: string },
  source: 'whatsapp' | 'email' = 'whatsapp'
): Promise<any> {
  const existing = await leadForContact(db, userId, contact.id)
  if (existing) return existing
  const { data, error } = await db
    .from('b2b_leads')
    .insert({ user_id: userId, contact_id: contact.id, source, stage: 'contactado', submitted_at: new Date().toISOString() })
    .select('*')
    .single()
  if (error) {
    const raced = await leadForContact(db, userId, contact.id)
    if (raced) return raced
    throw new Error(`lead: ${error.message}`)
  }
  await attachDeal(db, data, contact.name || (contact.phone ? `+${contact.phone}` : 'Email contact'))
  return data
}

/** Any message from the contact is news for the workflows, and re-opens a quiet lead. */
export async function onContactWrote(db: any, userId: string, contactId: string) {
  const lead = await leadForContact(db, userId, contactId)
  if (!lead) return
  await contactReplied(db, lead)
  if (lead.stage === 'sin_respuesta') await moveLead(db, userId, lead, 'contactado')
}

/** STOP: nothing queued for this person may still go out. */
export async function onContactOptedOut(db: any, userId: string, contactId: string) {
  const { data } = await db.from('b2b_leads').select('id').eq('user_id', userId).eq('contact_id', contactId)
  for (const l of data ?? []) await stopLead(db, l.id, 'asked not to be contacted')
  await db.from('ai_replies').update({ status: 'discarded', decided_at: new Date().toISOString() })
    .eq('user_id', userId).eq('contact_id', contactId).eq('status', 'draft')
}

/* ------------------------------------------------------------------ */
/* Meta: one lead, and the 15-minute safety net                        */
/* ------------------------------------------------------------------ */

/** `other_form`: it came from a form nobody chose, so it was left at Meta. */
export async function fetchAndSaveLead(db: any, config: B2bConfig, leadgenId: string, formId?: string | null): Promise<{ status: 'created' | 'exists' | 'other_form'; id?: string }> {
  const token = secretOf(config.page_access_token)
  if (!token) throw new Error('the Page access token is missing')
  const res = await graphFetch<MetaLead>(leadgenId, token, { query: { fields: LEAD_FIELDS } })
  if (!res.ok) throw new Error(res.error.message)

  const id = res.data.form_id ?? formId ?? null
  if (!config.lead_form_id || String(id) !== config.lead_form_id) return { status: 'other_form' }
  return saveMetaLead(db, config, { ...res.data, form_id: config.lead_form_id })
}

/**
 * Ask Meta for recent leads and save any the webhook missed. Looks back a full
 * day on every run: the unique lead ID makes re-reading free, and a short
 * look-back would turn one outage into lost leads.
 */
export async function pollMetaLeads(db: any): Promise<{ checked: number; recovered: number; errors: string[] }> {
  const { data: tenants } = await db.from('b2b_config').select('user_id').eq('intake_enabled', true).not('lead_form_id', 'is', null)
  const out = { checked: 0, recovered: 0, errors: [] as string[] }

  for (const t of tenants ?? []) {
    const config = await getB2bConfig(db, t.user_id)
    const started = new Date()
    let problem: string | null = null
    try {
      const token = secretOf(config.page_access_token)
      if (!token) throw new Error('the Page access token is missing')
      const last = config.last_polled_at ? new Date(config.last_polled_at).getTime() : started.getTime()
      const since = Math.floor(Math.min(last, started.getTime()) / 1000) - 86_400

      const leads = await graphFetch<{ data: MetaLead[] }>(`${config.lead_form_id}/leads`, token, {
        query: {
          fields: LEAD_FIELDS,
          limit: '100',
          filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]),
        },
      })
      if (!leads.ok) throw new Error(leads.error.message)
      for (const lead of leads.data.data ?? []) {
        // Whatever the filter did, never import a form's whole history.
        if (new Date(submittedAt(lead.created_time)).getTime() / 1000 < since) continue
        out.checked++
        const saved = await saveMetaLead(db, config, { ...lead, form_id: config.lead_form_id! })
        if (saved.status === 'created') out.recovered++
      }
    } catch (e: any) {
      problem = String(e?.message ?? e)
      out.errors.push(problem)
    }
    // Only a clean run moves the marker, so an outage is caught up on later.
    await db.from('b2b_config')
      .update({ last_error: problem, ...(problem ? {} : { last_polled_at: started.toISOString() }) })
      .eq('user_id', t.user_id)
    if (problem && problem !== config.last_error) {
      await notify(db, t.user_id, 'error', `Meta leads could not be read: ${problem}`, '/leads?tab=setup')
    }
  }
  return out
}
