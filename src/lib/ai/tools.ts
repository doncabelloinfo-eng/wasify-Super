import type Anthropic from '@anthropic-ai/sdk'
import { notify } from '@/lib/contacts'
import { normalize } from '@/lib/engines/types'
import { optOutContact } from '@/lib/engines/recovery'
import type { Segment } from '@/lib/b2b/facts'
import { DEFAULT_OFFER, kitRule, type Offer } from '@/lib/b2b/offer'
import { spanishPostalCode } from '@/lib/b2b/form'
import { ensureLeadForContact, refreshZone, setSegment, toShopify } from '@/lib/b2b/leads'
import { checkZone } from '@/lib/b2b/shopify'
import type { HistoryMessage } from './prompt'
import { unconfirmed } from './spoken'

/** The only things the agent can do. Nothing here can approve, sell or pay. */

const text = (description: string) => ({ type: 'string' as const, description })

export const toolsFor = (teamLanguage: string): Anthropic.Tool[] => [
  {
    name: 'update_contact',
    description: 'Guarda en la ficha los datos que el contacto acaba de dar. Manda solo los campos nuevos o corregidos.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: [],
      properties: {
        name: text('Nombre de la persona'),
        email: text('Email'),
        segment: { type: 'string', enum: ['SAL', 'TIE', 'DIS'], description: 'SAL salón o barbería; TIE tienda; DIS distribuidor. Sin local o sin negocio: no lo rellenes' },
        business_name: text('Nombre del negocio'),
        postal_code: text('Código postal español, 5 cifras'),
        address: text('Dirección de envío: calle, número y piso o local'),
        city: text('Población de la dirección de envío'),
        link: text('Instagram, web o ficha de Google Maps del negocio'),
        provinces: text('Distribuidores: provincias donde trabaja'),
        sales_points: text('Distribuidores: cuántos puntos de venta atiende'),
        tax_id: text('NIF, solo para abrir la cuenta mayorista'),
        kit_products: { type: 'array', items: { type: 'string' }, description: 'Productos elegidos para el kit, como máximo los que lleva el kit' },
        summary: text('Cómo queda la conversación, en una o dos frases en inglés, para el equipo'),
      },
    },
  },
  {
    name: 'check_postal_code',
    description: 'Mira si el puesto del mapa oficial de un código postal está libre.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false, required: ['postal_code'],
      properties: { postal_code: text('Código postal español, 5 cifras') },
    },
  },
  {
    name: 'search_products',
    description: 'Busca productos del catálogo. Devuelve nombre, PVP y el precio profesional por cantidad.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false, required: ['query'],
      properties: { query: text('Palabras del nombre del producto, por ejemplo "activador rizos". Vacío para ver una muestra del catálogo.') },
    },
  },
  {
    name: 'request_verification',
    description: 'Manda al equipo la prueba de que el negocio existe, para que una persona lo apruebe.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false, required: ['evidence', 'recommendation'],
      properties: {
        evidence: text(`Qué ha mandado y qué se ve. Escríbelo en ${teamLanguage}`),
        recommendation: { type: 'string', enum: ['approve', 'doubtful'], description: 'approve si la prueba es clara' },
      },
    },
  },
  {
    name: 'handoff_to_human',
    description: 'Para la IA en este chat y avisa al equipo.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false, required: ['reason', 'summary', 'suggested_reply'],
      properties: {
        reason: text(`Motivo en pocas palabras. Escríbelo en ${teamLanguage}`),
        summary: text(`Resumen corto: quién es, qué tipo de negocio, qué quiere y por qué lo pasas. Escríbelo en ${teamLanguage}`),
        suggested_reply: text('Respuesta en español lista para que la persona la edite y la envíe. No inventes condiciones.'),
      },
    },
  },
  {
    name: 'opt_out',
    description: 'El contacto ha pedido con claridad que no se le escriba más.',
    strict: true,
    input_schema: {
      type: 'object', additionalProperties: false, required: ['quote'],
      properties: { quote: text('Sus palabras exactas') },
    },
  },
]

export type ToolState = {
  db: any
  userId: string
  contact: any
  /** Null until there is something about a business to save. */
  lead: any | null
  conversationId: string
  /** Media references in the messages being answered: the proof for a verification. */
  mediaRefs: string[]
  /** Every price a tool returned, for the check on the answer. */
  amounts: number[]
  handoff: { reason: string; summary: string; suggestedReply: string } | null
  optedOut: boolean
  channel?: 'whatsapp' | 'email'
  used: string[]
  offer?: Offer
  /** The whole chat in order, to tell what was only said in a voice note. */
  messages?: HistoryMessage[]
}

/** A consumer asking about a parcel never becomes a B2B lead; a business does. */
async function leadOf(state: ToolState) {
  state.lead ??= await ensureLeadForContact(state.db, state.userId, state.contact, state.channel)
  return state.lead
}

const str = (v: unknown, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

export async function runTool(state: ToolState, name: string, raw: unknown): Promise<unknown> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  state.used.push(name)
  switch (name) {
    case 'update_contact': return updateContact(state, input)
    case 'check_postal_code': return postalCode(state, input)
    case 'search_products': return searchProducts(state, input)
    case 'request_verification': return requestVerification(state, input)
    case 'handoff_to_human':
      state.handoff = {
        reason: str(input.reason, 120) ?? 'Needs an answer from you',
        summary: str(input.summary, 800) ?? '',
        suggestedReply: str(input.suggested_reply, 900) ?? '',
      }
      return { ok: true }
    case 'opt_out': {
      const quote = str(input.quote, 200) ?? ''
      await optOutContact(state.db, state.userId, { contactId: state.contact.id, phone: state.contact.phone, keyword: 'ai', quote, source: state.channel })
      state.optedOut = true
      return { ok: true }
    }
    default: return { error: `herramienta desconocida: ${name}` }
  }
}

async function updateContact(state: ToolState, input: Record<string, unknown>) {
  const { db, contact } = state
  const saved: string[] = []
  const rejected: string[] = []

  const contactPatch: Record<string, unknown> = {}
  if (str(input.name, 80)) contactPatch.name = str(input.name, 80)
  const email = str(input.email, 120)?.toLowerCase()
  if (email) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) contactPatch.email = email
    else rejected.push('email: no es válido')
  }
  if (str(input.summary, 600)) {
    contactPatch.chat_summary = str(input.summary, 600)
    contactPatch.chat_summary_at = new Date().toISOString()
  }

  const leadPatch: Record<string, unknown> = {}
  for (const key of ['business_name', 'address', 'city', 'link', 'provinces', 'sales_points', 'tax_id']) {
    if (str(input[key])) leadPatch[key] = str(input[key])
  }
  if (str(input.postal_code)) {
    const cp = spanishPostalCode(str(input.postal_code))
    if (cp) leadPatch.postal_code = cp
    else rejected.push('postal_code: no es un código postal español')
  }
  const segment = ['SAL', 'TIE', 'DIS'].includes(String(input.segment)) ? (input.segment as Segment) : null
  if (Array.isArray(input.kit_products)) {
    const items = input.kit_products.map((p) => str(p, 120)).filter(Boolean) as string[]
    const offer = state.offer ?? DEFAULT_OFFER
    if (items.length && kitRule(offer, segment ?? state.lead?.segment) === 'none') rejected.push('kit_products: este tipo de negocio no recibe kit')
    else if (items.length > offer.kitItems) rejected.push(`kit_products: el kit lleva ${offer.kitItems} productos como máximo`)
    else if (items.length) leadPatch.kit_products = items
  }

  // Heard, not read: saved only once the contact has confirmed it.
  const confirm = ['address', 'city', 'postal_code', 'tax_id', 'sales_points'].filter((key) => leadPatch[key] && leadPatch[key] !== state.lead?.[key]
    && unconfirmed(String(leadPatch[key]), state.messages ?? [], onCard(state)))
  for (const key of confirm) {
    rejected.push(`${key}: lo ha dicho en una nota de voz. Repite "${leadPatch[key]}" en tu respuesta y pregunta si es correcto; guárdalo cuando lo confirme`)
    delete leadPatch[key]
  }

  const lead = segment || Object.keys(leadPatch).length ? await leadOf(state) : state.lead

  if (leadPatch.business_name) contactPatch.company = leadPatch.business_name
  if (leadPatch.postal_code) contactPatch.postcode = leadPatch.postal_code

  if (Object.keys(contactPatch).length) {
    const { error } = await db.from('contacts').update(contactPatch).eq('id', contact.id).eq('user_id', state.userId)
    if (error) return { error: 'no se ha podido guardar' }
    Object.assign(contact, contactPatch)
  }
  if (Object.keys(leadPatch).length) {
    const { error } = await db.from('b2b_leads').update(leadPatch).eq('id', lead.id).eq('user_id', state.userId)
    if (error) return { error: 'no se ha podido guardar' }
    Object.assign(lead, leadPatch)
    if (leadPatch.business_name && lead.deal_id) {
      await db.from('deals').update({ title: leadPatch.business_name }).eq('id', lead.deal_id).eq('user_id', state.userId)
    }
  }
  if (segment && segment !== lead.segment) {
    await setSegment(db, lead, segment)
    saved.push('segment')
  }
  if (leadPatch.postal_code) await refreshZone(db, lead)
  // A new or corrected detail belongs in Shopify too. The summary of the chat does not change there each time.
  if (lead && (contactPatch.name || contactPatch.email || segment || Object.keys(leadPatch).length)) await toShopify(db, lead)

  saved.push(...Object.keys(contactPatch).filter((k) => k !== 'chat_summary_at'), ...Object.keys(leadPatch))
  return { saved: [...new Set(saved)], ...(rejected.length ? { rejected } : {}) }
}

/** What the card already says, so it needs no second confirmation. */
export const onCard = ({ lead }: Pick<ToolState, 'lead'>): Array<string | null> => (lead ? [lead.address, lead.city, lead.postal_code, lead.tax_id, lead.sales_points] : [])

async function postalCode(state: ToolState, input: Record<string, unknown>) {
  const cp = spanishPostalCode(str(input.postal_code))
  if (!cp) return { error: 'no es un código postal español de 5 cifras' }
  return { postal_code: cp, map_place: await checkZone(state.userId, cp) }
}

async function searchProducts(state: ToolState, input: Record<string, unknown>) {
  const { data } = await state.db.from('b2b_products').select('title, variant, pvp, tiers').eq('user_id', state.userId).order('title').limit(1000)
  const all: any[] = data ?? []
  if (!all.length) return { error: 'la lista de precios no está cargada; no des precios y pasa el chat si los necesita' }

  const words = normalize(str(input.query) ?? '').split(/[^a-z0-9]+/).filter((w) => w.length > 2)
  // "rizos" should find "rizado": compare on the first letters of each word.
  const stem = (w: string) => (w.length > 5 ? w.slice(0, -2) : w)
  const scored = all
    .map((p) => {
      const name = normalize(`${p.title} ${p.variant ?? ''}`)
      return { p, score: words.filter((w) => name.includes(stem(w))).length }
    })
    .filter((s) => !words.length || s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
  if (!scored.length) return { products: [], note: 'no hay ningún producto con ese nombre' }

  // A distributor's terms are not decided, so the agent never sees them.
  const distributor = state.lead?.segment === 'DIS'
  const products = scored.map(({ p }) => {
    state.amounts.push(Number(p.pvp))
    if (!distributor) for (const t of p.tiers) state.amounts.push(Number(t.price))
    return {
      name: [p.title, p.variant].filter(Boolean).join(' – '),
      pvp_eur: Number(p.pvp),
      ...(distributor ? {} : { professional_price_eur: p.tiers.map((t: any) => ({ from_units: t.min, each: Number(t.price) })) }),
    }
  })
  return { products, iva: 'incluido', ...(distributor ? { note: 'distribuidor: no hay precio de compra; lo da una persona' } : {}) }
}

async function requestVerification(state: ToolState, input: Record<string, unknown>) {
  const { db } = state
  const lead = await leadOf(state)
  if (lead.verification === 'approved') return { ok: true, note: 'el negocio ya está verificado' }
  const note = `${input.recommendation === 'approve' ? 'Theek lagta hai' : 'Shak hai'} — ${str(input.evidence, 600) ?? ''}`
  const media = [...new Set([...(lead.verification_media ?? []), ...state.mediaRefs])]
  const { error } = await db.from('b2b_leads')
    .update({ verification: 'requested', verification_note: note, verification_media: media })
    .eq('id', lead.id).eq('user_id', state.userId)
  if (error) return { error: 'no se ha podido guardar; pasa el chat a una persona' }
  Object.assign(lead, { verification: 'requested', verification_note: note, verification_media: media })
  await notify(db, state.userId, 'warning', `Verification waiting: ${lead.business_name || state.contact.name || (state.contact.phone ? `+${state.contact.phone}` : state.contact.email)}. ${note}`, `/leads?id=${lead.id}`)
  return { ok: true, note: 'enviado al equipo; no lo comentes y sigue con lo que falte' }
}
