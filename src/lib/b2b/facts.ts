/**
 * The B2B offer, the pipeline and the message texts — one place.
 *
 * The agent's prompt, its reply checks, the follow-up sequence and the
 * templates all read from here, so an offer can never say one thing in a
 * template and another in a chat. This repository is public: only what the
 * public landing page already says belongs in this file. Wholesale prices are
 * NOT here; they are synced into b2b_products.
 */

export type Segment = 'SAL' | 'TIE' | 'DIS'

export const SEGMENT_LABEL: Record<Segment, string> = {
  SAL: 'Salon / barbershop',
  TIE: 'Shop',
  DIS: 'Distributor',
}

/** Where a lead that did not fill in the Meta form came from. */
export const LEAD_SOURCE: Record<string, { short: string; long: string }> = {
  meta_form: { short: 'Meta form', long: 'Meta form' },
  whatsapp: { short: 'WhatsApp', long: 'Wrote on WhatsApp' },
  email: { short: 'Email', long: 'Wrote by email' },
  shopify: { short: 'Website', long: 'Asked for a wholesale account on the website' },
}

export const OFFER = {
  kitItems: 5,
  kitMaxValue: 70,
  firstOrderDiscount: 60,
  /** units → discount against PVP, IVA included */
  ladder: [
    { units: '1–2', pct: 10 },
    { units: '3', pct: 20 },
    { units: '6', pct: 30 },
    { units: '12', pct: 35 },
    { units: '24', pct: 40 },
  ],
  freeShippingFrom: 120,
  /** Null until the owner decides what a distributor gets on a first order. */
  distributorFirstOrderDiscount: null as number | null,
  accountUrl: 'https://doncabellopro.com/pages/cuenta-mayorista',
  mapUrl: 'https://doncabellopro.com/pages/donde-comprar',
} as const

/* ------------------------------------------------------------------ */
/* Pipeline                                                            */
/* ------------------------------------------------------------------ */

export type StageKey =
  | 'nuevo' | 'contactado' | 'verificado' | 'kit_enviado' | 'kit_recibido'
  | 'cuenta' | 'primer_pedido' | 'activo' | 'no_cualificado' | 'sin_respuesta'

/** `name` is what the team reads. `event` is what Meta gets: once events have been sent, it must not change. */
export type StageDef = { key: StageKey; name: string; event: string; prob: number; won?: boolean; lost?: boolean }

export const STAGES: StageDef[] = [
  { key: 'nuevo', name: 'New lead', event: 'Nuevo lead', prob: 5 },
  { key: 'contactado', name: 'Contacted', event: 'Contactado', prob: 10 },
  { key: 'verificado', name: 'Verified', event: 'Verificado', prob: 30 },
  { key: 'kit_enviado', name: 'Kit sent', event: 'Kit enviado', prob: 40 },
  { key: 'kit_recibido', name: 'Kit received', event: 'Kit recibido', prob: 50 },
  { key: 'cuenta', name: 'Wholesale account', event: 'Cuenta mayorista', prob: 70 },
  { key: 'primer_pedido', name: 'First order', event: 'Primer pedido', prob: 90 },
  { key: 'activo', name: 'Active', event: 'Activo', prob: 100, won: true },
  { key: 'no_cualificado', name: 'Not qualified', event: 'No cualificado', prob: 0, lost: true },
  { key: 'sin_respuesta', name: 'No answer', event: 'Sin respuesta', prob: 0, lost: true },
]

export const PIPELINE_NAME = 'B2B Spain'

export const isStageKey = (v: unknown): v is StageKey => STAGES.some((s) => s.key === v)
export const stageDef = (key: StageKey) => STAGES.find((s) => s.key === key)!
export const stageIndex = (key: StageKey) => STAGES.findIndex((s) => s.key === key)
/** Blue is the start, green a real business, gray closed. Amber is kept for "needs you". */
export const STAGE_TONE: Record<StageKey, 'blue' | 'green' | 'gray'> = {
  nuevo: 'blue', contactado: 'blue', verificado: 'green', kit_enviado: 'green', kit_recibido: 'green',
  cuenta: 'green', primer_pedido: 'green', activo: 'green', no_cualificado: 'gray', sin_respuesta: 'gray',
}
/** Leads leave the active list here; a reply re-opens only `sin_respuesta`. */
export const CLOSED_STAGES: StageKey[] = ['no_cualificado', 'sin_respuesta']

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

export type MessageKind = 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8' | 'M8B' | 'M9' | 'M10' | 'W1' | 'W2'

type LeadVars = { name: string; business: string; tracking: string }

export type MessageDef = {
  /** Meta template name, or null when it is only ever sent as free text. */
  template: string | null
  category: 'UTILITY' | 'MARKETING'
  /** Subject line when it goes by email. The words are the same on both. */
  subject: string
  body: string
  vars: Array<keyof LeadVars>
  samples: string[]
  /** Stops as soon as the contact writes: it only exists to get an answer. */
  nudge?: boolean
}

/**
 * Meta refuses a body that starts or ends with a variable, which is the only
 * reason M5 carries a closing sentence the draft script did not have.
 *
 * The free kit: a salon gets it without an order, a shop gets it inside its
 * first order, a distributor gets none. No text tells anybody that they are
 * being checked.
 */
export const MESSAGES: Record<string, MessageDef> = {
  M1: {
    subject: 'Tu solicitud del kit gratis de Don Cabello',
    template: 'b2b_m1_bienvenida',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Hemos recibido tu solicitud del kit gratis para {{2}}. Para prepararlo, ¿nos envías una foto del local o tu ficha de Google Maps?',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
  },
  M1_TIE: {
    subject: 'Tu solicitud del kit gratis de Don Cabello',
    template: 'b2b_m1_bienvenida_tienda',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Hemos recibido tu solicitud del kit gratis para {{2}}. En las tiendas, el kit va incluido con el primer pedido. ¿Nos envías una foto de la tienda o tu ficha de Google Maps para prepararlo?',
    vars: ['name', 'business'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M2: {
    subject: 'Tu kit gratis sigue pendiente',
    template: 'b2b_m2_recordatorio',
    category: 'UTILITY',
    body: 'Hola {{1}}, tu solicitud del kit gratis para {{2}} sigue pendiente. Con una foto del local o tu ficha de Google Maps la dejamos lista.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
    nudge: true,
  },
  M3: {
    subject: 'Cerramos tu solicitud del kit por ahora',
    template: 'b2b_m3_cierre',
    category: 'UTILITY',
    body: 'Hola {{1}}, cerramos tu solicitud por ahora. Si todavía te interesa Don Cabello para {{2}}, respóndenos aquí y la reabrimos.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
    nudge: true,
  },
  M4: {
    subject: 'Elige los productos de tu kit gratis',
    // Approval can come days after their last message, when only a template gets through.
    template: 'b2b_m4_verificado',
    category: 'UTILITY',
    body: 'Hola {{1}}, ya podemos preparar el kit gratis de {{2}}. Elige los 5 productos y confírmanos la dirección de envío. Llega en 48–72 h.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
  },
  M4_TIE: {
    subject: 'Tu primer pedido, con tu kit gratis incluido',
    template: 'b2b_m4_verificado_tienda',
    category: 'MARKETING',
    body: 'Hola {{1}}, ya podemos preparar el primer pedido de {{2}}: tienes un 60% de descuento en todo el catálogo y tu kit gratis de 5 productos va incluido. Dinos qué productos quieres y te lo dejamos listo.',
    vars: ['name', 'business'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M5: {
    subject: 'Tu kit va en camino',
    template: 'b2b_m5_kit_enviado',
    category: 'UTILITY',
    body: 'Tu kit ya va en camino. Seguimiento: {{1}} Si necesitas algo, escríbenos por aquí.',
    vars: ['tracking'],
    samples: ['https://www.correos.es/seguimiento'],
  },
  M6_SAL: {
    subject: '¿Qué tal los productos en el salón?',
    template: 'b2b_m6_opinion_salon',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis probado los productos en el salón? ¿Cuál os ha gustado más?',
    vars: ['name'],
    samples: ['María'],
  },
  M6_TIE: {
    subject: '¿Qué te han parecido los productos?',
    template: 'b2b_m6_opinion_tienda',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis visto los productos? ¿Cuáles encajan mejor en tu tienda?',
    vars: ['name'],
    samples: ['María'],
  },
  M7: {
    subject: 'Tu primer pedido con un 60% de descuento',
    template: 'b2b_m7_primer_pedido',
    category: 'MARKETING',
    body: `En tu primer pedido tienes un 60% de descuento en todo el catálogo. Abre tu cuenta mayorista aquí: ${OFFER.accountUrl}. Después dinos qué productos quieres y te preparamos el pedido.`,
    vars: [],
    samples: [],
  },
  M8: {
    subject: 'Publicamos tu negocio en el mapa oficial',
    template: 'b2b_m8_alta_mapa',
    category: 'UTILITY',
    body: `¡Gracias por tu primer pedido! Rellena esta ficha y publicamos tu negocio en el mapa oficial: ${OFFER.mapUrl}. Si tienes dudas, escríbenos por aquí.`,
    vars: [],
    samples: [],
  },
  M8B: {
    subject: 'Gracias por tu primer pedido',
    template: 'b2b_m8b_lista_espera',
    category: 'UTILITY',
    body: '¡Gracias por tu primer pedido! En tu código postal ya hay un punto oficial en el mapa, así que te apuntamos en la lista de espera. Tus condiciones de compra son las mismas.',
    vars: [],
    samples: [],
  },
  M9: {
    // Replaces M7 once the account is open: the same offer, without asking
    // them to open what they already have.
    template: 'b2b_m9_cuenta_activa',
    category: 'MARKETING',
    subject: 'Tu cuenta mayorista ya está activa',
    body: 'Hola {{1}}, la cuenta mayorista de {{2}} ya está activa. En tu primer pedido tienes un 60% de descuento en todo el catálogo. Dinos qué productos quieres y te preparamos el pedido.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
  },
  M9_TIE: {
    template: 'b2b_m9_cuenta_activa_tienda',
    category: 'MARKETING',
    subject: 'Tu cuenta mayorista ya está activa',
    body: 'Hola {{1}}, la cuenta mayorista de {{2}} ya está activa. En tu primer pedido tienes un 60% de descuento en todo el catálogo y tu kit gratis de 5 productos va incluido. Dinos qué productos quieres y te preparamos el pedido.',
    vars: ['name', 'business'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M9_DIS: {
    template: 'b2b_m9_cuenta_distribuidor',
    category: 'UTILITY',
    subject: 'Tu cuenta de distribuidor ya está activa',
    body: 'Hola {{1}}, la cuenta de distribuidor de {{2}} ya está activa. Si necesitas algo, escríbenos por aquí.',
    vars: ['name', 'business'],
    samples: ['Carlos', 'Distribuciones Carlos'],
  },
  M10: {
    template: 'b2b_m10_reposicion',
    category: 'MARKETING',
    subject: '¿Te preparamos una reposición?',
    body: 'Hola {{1}}, hace un mes de tu último pedido. ¿Te preparamos una reposición para {{2}}? Dinos qué productos necesitas y te lo dejamos listo.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
  },
  W1: {
    subject: 'Tu interés en distribuir Don Cabello',
    template: 'b2b_w1_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Gracias por tu interés en distribuir la marca. ¿Qué día te viene bien una llamada corta para conocer {{2}} y tu zona de trabajo?',
    vars: ['name', 'business'],
    samples: ['Carlos', 'Distribuciones Carlos'],
  },
  W2: {
    subject: 'Información de la gama Don Cabello',
    template: 'b2b_w2_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, ¿prefieres que te enviemos primero información de la gama por aquí?',
    vars: ['name'],
    samples: ['Carlos'],
    nudge: true,
  },
}

/**
 * The messages a new stage brings with it, and after how many days. The
 * question on the screen and the sending both read this list, so what a
 * person is shown is what goes out.
 */
export function stageMessages(
  lead: { segment?: Segment | null; tracking_url?: string | null; account_active_at?: string | null; shopify_company_id?: string | null; zone_status?: string | null },
  to: StageKey
): Array<{ kind: MessageKind; days: number }> {
  // There is no kit for a distributor: a person arranges their area with them.
  if (lead.segment === 'DIS') return []
  if (to === 'kit_enviado') return lead.tracking_url ? [{ kind: 'M5', days: 0 }] : []
  // Salon or shop decides how they get the kit, so no type means no promise.
  if (to === 'verificado') return lead.segment ? [{ kind: 'M4', days: 0 }] : []
  if (to === 'primer_pedido') {
    const thanks: MessageKind = lead.zone_status === 'taken' ? 'M8B' : 'M8'
    // A shop has its kit in this parcel: a few days to arrive, a few to look at it.
    return [{ kind: thanks, days: 0 }, ...(lead.segment === 'TIE' ? [{ kind: 'M6' as const, days: 7 }] : [])]
  }
  if (to !== 'kit_recibido') return []
  if (lead.segment === 'TIE') return [{ kind: 'M6', days: 3 }]
  // M7 asks them to request an account; one that has already asked waits for us.
  const offer: MessageKind | null = lead.account_active_at ? 'M9' : lead.shopify_company_id ? null : 'M7'
  return [{ kind: 'M6', days: 3 }, ...(offer ? [{ kind: offer, days: 7 }] : [])]
}

/** What was typed or pasted as the tracking of a parcel, as a link. Null when it is neither a link nor a number. */
export function trackingLink(input: unknown): string | null {
  const v = String(input ?? '').trim()
  if (/^https:\/\/\S+\.\S+$/.test(v)) return v
  if (/^http:\/\/\S+\.\S+$/.test(v)) return v.replace(/^http:/, 'https:')
  if (/^[A-Z]{2}[A-Z0-9]{11,25}$/i.test(v)) return `https://www.correos.es/es/es/herramientas/localizador/envios/detalle?tracking-number=${v.toUpperCase()}`
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return `https://${v}`
  return null
}

/** Internal alert to the owner's own phone. Never sent to a lead. */
export const ALERT_TEMPLATE = {
  name: 'b2b_team_alert',
  language: 'en',
  category: 'UTILITY' as const,
  body: 'B2B alert: {{1}} needs a person. Reason: {{2}}. Summary: {{3}}. Open the chat in the app to answer.',
  samples: ['Peluquería María', 'asks for a call', 'Wants to talk about prices'],
}

/**
 * A queued message is named "M1", "E:M1" when it goes by email, and
 * "M10:<order>" when it can happen more than once in a lead's life.
 */
export const baseKind = (kind: string) => kind.replace(/^E:/, '').split(':')[0]
export const isEmailKind = (kind: string) => kind.startsWith('E:')

const KIND_TITLE: Record<string, string> = {
  M1: 'Welcome', M2: 'Reminder', M3: 'Closing', M4: 'Verified', M5: 'Kit sent', M6: 'Opinion', M7: 'First order offer',
  M8: 'Map listing', M8B: 'Waiting list', M9: 'Account active', M10: 'Reorder', W1: 'Distributor welcome', W2: 'Distributor reminder',
}
/** "E:M1" → "M1 Welcome", for the team's screens. */
export const kindTitle = (kind: string) => [baseKind(kind), KIND_TITLE[baseKind(kind)]].filter(Boolean).join(' ')
/** "E:M1" → "Welcome", where the number would mean nothing. */
export const kindLabel = (kind: string) => KIND_TITLE[baseKind(kind)] ?? 'Message'

/** Templates that write to the team's own phone: never something to send to a contact. */
export const isTeamTemplate = (name: string) => name === ALERT_TEMPLATE.name || name === 'b2b_aviso_equipo'

const templateKey = (name: string) => Object.keys(MESSAGES).find((k) => MESSAGES[k].template === name) ?? null
const TITLE_EXTRA: Record<string, string> = {
  M1_TIE: 'Welcome, shop', M4_TIE: 'Verified, shop', M6_SAL: 'Opinion, salon', M6_TIE: 'Opinion, shop',
  M9_TIE: 'Account active, shop', M9_DIS: 'Account active, distributor',
}

/** "b2b_m4_verificado" → "Verified"; any other name just loses its underscores. */
export function templateTitle(name: string): string {
  const key = templateKey(name)
  if (key) return TITLE_EXTRA[key] ?? kindLabel(key)
  if (isTeamTemplate(name)) return 'Alert to the team'
  const words = name.replace(/_+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const VAR_LABEL: Record<keyof LeadVars, string> = { name: 'First name', business: 'Business name', tracking: 'Tracking link' }

/** What {{1}}, {{2}}… stand for in one of our own templates, filled in for this contact. */
export function templateFields(
  name: string,
  lead: { business_name?: string | null; tracking_url?: string | null } | null,
  contactName: string | null | undefined
): Array<{ label: string; value: string }> | null {
  const key = templateKey(name)
  if (!key) return null
  const values = messageVars(MESSAGES[key], lead ?? {}, contactName)
  return MESSAGES[key].vars.map((v, i) => ({ label: VAR_LABEL[v], value: values[i] }))
}

/** Some kinds are worded per segment (M1_TIE, M9_DIS…); without a wording of its own, a segment gets the general one. */
export function messageFor(kind: string, segment: Segment | null): MessageDef | null {
  const base = baseKind(kind)
  return MESSAGES[`${base}_${segment}`] ?? MESSAGES[base] ?? MESSAGES[`${base}_SAL`] ?? null
}

/** The email version: the approved words, plus how to answer and who writes. */
export const emailBody = (text: string) => `${text}\n\nPuedes responder directamente a este email.\n\nEquipo Don Cabello`

/** Values for {{1}}, {{2}}… Meta rejects an empty one, so each has a fallback. */
export function messageVars(
  def: MessageDef,
  lead: { business_name?: string | null; tracking_url?: string | null },
  contactName: string | null | undefined
): string[] {
  const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const first = clean(contactName).split(' ')[0]
  const values: LeadVars = {
    name: first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : 'buenas',
    business: clean(lead.business_name) || 'tu negocio',
    tracking: (lead.tracking_url ?? '').trim(),
  }
  return def.vars.map((v) => values[v])
}

export function renderMessage(body: string, vars: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_m, n) => vars[Number(n) - 1] ?? '')
}

/** Every template to create in Meta, in the shape message_templates stores. */
export function templateDrafts() {
  const rows = Object.values(MESSAGES)
    .filter((m) => m.template)
    .map((m) => ({ name: m.template!, language: 'es', category: m.category, body_text: m.body, samples: m.samples }))
  rows.push({
    name: ALERT_TEMPLATE.name,
    language: ALERT_TEMPLATE.language,
    category: ALERT_TEMPLATE.category,
    body_text: ALERT_TEMPLATE.body,
    samples: ALERT_TEMPLATE.samples,
  })
  return rows
}
