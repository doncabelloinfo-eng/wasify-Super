import { valuesFor, VARS, varsOf, type VarKey } from '@/lib/workflows/vars'
import { DEFAULT_OFFER, type Offer } from './offer'

/**
 * The pipeline, and the message texts a new installation starts with.
 *
 * What the business offers is in ./offer and is edited in Settings. Which
 * message goes out when is decided by the workflows. This repository is
 * public: wholesale prices are never here; they are synced into b2b_products.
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

export type MessageDef = {
  template: string
  category: 'UTILITY' | 'MARKETING'
  /** Subject line when it goes by email. The words are the same on both. */
  subject: string
  body: string
  vars: VarKey[]
  samples: string[]
  /** Stops as soon as the contact writes: it only exists to get an answer. */
  nudge?: boolean
}

/**
 * Meta refuses a body that starts or ends with a variable, which is the only
 * reason M5 carries a closing sentence the draft script did not have.
 *
 * These are the texts of the ready-made lead journey. Once saved as templates
 * they belong to the account, which edits them in Workflows. No text tells
 * anybody that they are being checked.
 */
export const MESSAGES: Record<string, MessageDef> = {
  M1: {
    subject: 'Tu solicitud del kit gratis de Don Cabello',
    template: 'b2b_m1_bienvenida',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Hemos recibido tu solicitud del kit gratis para {{2}}. Para prepararlo, ¿nos envías una foto del local o tu ficha de Google Maps?',
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
  },
  M1_TIE: {
    subject: 'Tu solicitud del kit gratis de Don Cabello',
    template: 'b2b_m1_bienvenida_tienda',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Hemos recibido tu solicitud del kit gratis para {{2}}. En las tiendas, el kit va incluido con el primer pedido. ¿Nos envías una foto de la tienda o tu ficha de Google Maps para prepararlo?',
    vars: ['first_name', 'business_name'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M2: {
    subject: 'Tu kit gratis sigue pendiente',
    template: 'b2b_m2_recordatorio',
    category: 'UTILITY',
    body: 'Hola {{1}}, tu solicitud del kit gratis para {{2}} sigue pendiente. Con una foto del local o tu ficha de Google Maps la dejamos lista.',
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
    nudge: true,
  },
  M3: {
    subject: 'Cerramos tu solicitud del kit por ahora',
    template: 'b2b_m3_cierre',
    category: 'UTILITY',
    body: 'Hola {{1}}, cerramos tu solicitud por ahora. Si todavía te interesa Don Cabello para {{2}}, respóndenos aquí y la reabrimos.',
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
    nudge: true,
  },
  M4: {
    subject: 'Elige los productos de tu kit gratis',
    // Approval can come days after their last message, when only a template gets through.
    template: 'b2b_m4_verificado',
    category: 'UTILITY',
    body: 'Hola {{1}}, ya podemos preparar el kit gratis de {{2}}. Elige los 5 productos y confírmanos la dirección de envío. Llega en 48–72 h.',
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
  },
  M4_TIE: {
    subject: 'Tu primer pedido, con tu kit gratis incluido',
    template: 'b2b_m4_verificado_tienda',
    category: 'MARKETING',
    body: 'Hola {{1}}, ya podemos preparar el primer pedido de {{2}}: tienes un 60% de descuento en todo el catálogo y tu kit gratis de 5 productos va incluido. Dinos qué productos quieres y te lo dejamos listo.',
    vars: ['first_name', 'business_name'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M5: {
    subject: 'Tu kit va en camino',
    template: 'b2b_m5_kit_enviado',
    category: 'UTILITY',
    body: 'Tu kit ya va en camino. Seguimiento: {{1}} Si necesitas algo, escríbenos por aquí.',
    vars: ['tracking_link'],
    samples: ['https://www.correos.es/seguimiento'],
  },
  M6_SAL: {
    subject: '¿Qué tal los productos en el salón?',
    template: 'b2b_m6_opinion_salon',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis probado los productos en el salón? ¿Cuál os ha gustado más?',
    vars: ['first_name'],
    samples: ['María'],
  },
  M6_TIE: {
    subject: '¿Qué te han parecido los productos?',
    template: 'b2b_m6_opinion_tienda',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis visto los productos? ¿Cuáles encajan mejor en tu tienda?',
    vars: ['first_name'],
    samples: ['María'],
  },
  M7: {
    subject: 'Tu primer pedido con un 60% de descuento',
    template: 'b2b_m7_primer_pedido',
    category: 'MARKETING',
    body: `En tu primer pedido tienes un 60% de descuento en todo el catálogo. Abre tu cuenta mayorista aquí: ${DEFAULT_OFFER.accountUrl}. Después dinos qué productos quieres y te preparamos el pedido.`,
    vars: [],
    samples: [],
  },
  M8: {
    subject: 'Publicamos tu negocio en el mapa oficial',
    template: 'b2b_m8_alta_mapa',
    category: 'UTILITY',
    body: `¡Gracias por tu primer pedido! Rellena esta ficha y publicamos tu negocio en el mapa oficial: ${DEFAULT_OFFER.mapUrl}. Si tienes dudas, escríbenos por aquí.`,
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
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
  },
  M9_TIE: {
    template: 'b2b_m9_cuenta_activa_tienda',
    category: 'MARKETING',
    subject: 'Tu cuenta mayorista ya está activa',
    body: 'Hola {{1}}, la cuenta mayorista de {{2}} ya está activa. En tu primer pedido tienes un 60% de descuento en todo el catálogo y tu kit gratis de 5 productos va incluido. Dinos qué productos quieres y te preparamos el pedido.',
    vars: ['first_name', 'business_name'],
    samples: ['Ana', 'Tienda Ana'],
  },
  M9_DIS: {
    template: 'b2b_m9_cuenta_distribuidor',
    category: 'UTILITY',
    subject: 'Tu cuenta de distribuidor ya está activa',
    body: 'Hola {{1}}, la cuenta de distribuidor de {{2}} ya está activa. Si necesitas algo, escríbenos por aquí.',
    vars: ['first_name', 'business_name'],
    samples: ['Carlos', 'Distribuciones Carlos'],
  },
  M10: {
    template: 'b2b_m10_reposicion',
    category: 'MARKETING',
    subject: '¿Te preparamos una reposición?',
    body: 'Hola {{1}}, hace un mes de tu último pedido. ¿Te preparamos una reposición para {{2}}? Dinos qué productos necesitas y te lo dejamos listo.',
    vars: ['first_name', 'business_name'],
    samples: ['María', 'Peluquería María'],
  },
  W1: {
    subject: 'Tu interés en distribuir Don Cabello',
    template: 'b2b_w1_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Gracias por tu interés en distribuir la marca. ¿Qué día te viene bien una llamada corta para conocer {{2}} y tu zona de trabajo?',
    vars: ['first_name', 'business_name'],
    samples: ['Carlos', 'Distribuciones Carlos'],
  },
  W2: {
    subject: 'Información de la gama Don Cabello',
    template: 'b2b_w2_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, ¿prefieres que te enviemos primero información de la gama por aquí?',
    vars: ['first_name'],
    samples: ['Carlos'],
    nudge: true,
  },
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
 * "M10:<order>" when it can happen more than once in a lead's life. A message
 * somebody added to a workflow is "F-<step>".
 */
export const baseKind = (kind: string) => kind.replace(/^E:/, '').split(':')[0]
export const isEmailKind = (kind: string) => kind.startsWith('E:')

const KIND_TITLE: Record<string, string> = {
  M1: 'Welcome', M2: 'Reminder', M3: 'Closing', M4: 'Verified', M5: 'Kit sent', M6: 'Opinion', M7: 'First order offer',
  M8: 'Map listing', M8B: 'Waiting list', M9: 'Account active', M10: 'Reorder', W1: 'Distributor welcome', W2: 'Distributor reminder',
}
const TITLE_EXTRA: Record<string, string> = {
  M1_TIE: 'Welcome, shop', M4_TIE: 'Verified, shop', M6_SAL: 'Opinion, salon', M6_TIE: 'Opinion, shop',
  M9_TIE: 'Account active, shop', M9_DIS: 'Account active, distributor',
}
/** "E:M1_TIE" → "Welcome, shop" */
export function kindLabel(kind: string): string {
  const base = baseKind(kind)
  return TITLE_EXTRA[base] ?? KIND_TITLE[base] ?? (base.startsWith('F-') ? 'Workflow message' : 'Message')
}

/** Templates that write to the team's own phone: never something to send to a contact. */
export const isTeamTemplate = (name: string) => name === ALERT_TEMPLATE.name || name === 'b2b_aviso_equipo'

const templateKey = (name: string) => Object.keys(MESSAGES).find((k) => MESSAGES[k].template === name) ?? null
/** "b2b_m4_verificado" → "Verified"; any other name just loses its underscores. */
export function templateTitle(name: string): string {
  const [, own, version] = name.match(/^(.*?)(?:_v(\d+))?$/)!
  const key = templateKey(own)
  if (key) return `${kindLabel(key)}${version ? ` (version ${version})` : ''}`
  if (isTeamTemplate(name)) return 'Alert to the team'
  const words = name.replace(/_+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What {{1}}, {{2}}… stand for in a template, by its own list or by ours. */
export const templateVars = (name: string, own?: unknown): VarKey[] => {
  const saved = varsOf(own)
  return saved.length ? saved : MESSAGES[templateKey(name) ?? '']?.vars ?? []
}

/** The blanks of a template, filled in for this contact. Null when nobody said what they stand for. */
export function templateFields(
  template: { name: string; vars?: unknown },
  lead: { business_name?: string | null; tracking_url?: string | null; postal_code?: string | null } | null,
  contactName: string | null | undefined,
  offer: Offer = DEFAULT_OFFER
): Array<{ label: string; value: string }> | null {
  const vars = templateVars(template.name, template.vars)
  if (!vars.length && !templateKey(template.name)) return null
  const values = valuesFor(lead, contactName, offer)
  return vars.map((v) => ({ label: VARS[v].label, value: values[v] }))
}

/** The email version: the approved words, plus how to answer and who writes. */
export const emailBody = (text: string, offer: Offer = DEFAULT_OFFER) => [text, offer.emailClosing].filter(Boolean).join('\n\n')

/** Every template to create in Meta, in the shape message_templates stores. */
export function templateDrafts() {
  const rows = Object.values(MESSAGES)
    .map((m) => ({ name: m.template, language: 'es', category: m.category, body_text: m.body, samples: m.samples, vars: m.vars as string[] }))
  rows.push({
    name: ALERT_TEMPLATE.name,
    language: ALERT_TEMPLATE.language,
    category: ALERT_TEMPLATE.category,
    body_text: ALERT_TEMPLATE.body,
    samples: ALERT_TEMPLATE.samples,
    vars: [],
  })
  return rows
}
