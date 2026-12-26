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
  SAL: 'Salón / barbería',
  TIE: 'Tienda',
  DIS: 'Distribuidor',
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

export type StageDef = { key: StageKey; name: string; prob: number; won?: boolean; lost?: boolean }

export const STAGES: StageDef[] = [
  { key: 'nuevo', name: 'Nuevo lead', prob: 5 },
  { key: 'contactado', name: 'Contactado', prob: 10 },
  { key: 'verificado', name: 'Verificado', prob: 30 },
  { key: 'kit_enviado', name: 'Kit enviado', prob: 40 },
  { key: 'kit_recibido', name: 'Kit recibido', prob: 50 },
  { key: 'cuenta', name: 'Cuenta mayorista', prob: 70 },
  { key: 'primer_pedido', name: 'Primer pedido', prob: 90 },
  { key: 'activo', name: 'Activo', prob: 100, won: true },
  { key: 'no_cualificado', name: 'No cualificado', prob: 0, lost: true },
  { key: 'sin_respuesta', name: 'Sin respuesta', prob: 0, lost: true },
]

export const PIPELINE_NAME = 'B2B España'

export const isStageKey = (v: unknown): v is StageKey => STAGES.some((s) => s.key === v)
export const stageDef = (key: StageKey) => STAGES.find((s) => s.key === key)!
export const stageIndex = (key: StageKey) => STAGES.findIndex((s) => s.key === key)
/** Leads leave the active list here; a reply re-opens only `sin_respuesta`. */
export const CLOSED_STAGES: StageKey[] = ['no_cualificado', 'sin_respuesta']

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

export type MessageKind = 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7' | 'M8' | 'M8B' | 'W1' | 'W2'

type LeadVars = { name: string; business: string; tracking: string }

export type MessageDef = {
  /** Meta template name, or null when it is only ever sent as free text. */
  template: string | null
  category: 'UTILITY' | 'MARKETING'
  body: string
  vars: Array<keyof LeadVars>
  samples: string[]
  /** Stops as soon as the contact writes: it only exists to get an answer. */
  nudge?: boolean
}

/**
 * Meta refuses a body that starts or ends with a variable, which is the only
 * reason M5 carries a closing sentence the draft script did not have.
 */
export const MESSAGES: Record<string, MessageDef> = {
  M1: {
    template: 'b2b_m1_bienvenida',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Hemos recibido tu solicitud del kit gratis para {{2}}. Para verificarlo, ¿nos envías una foto del local o tu ficha de Google Maps?',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
  },
  M2: {
    template: 'b2b_m2_recordatorio',
    category: 'UTILITY',
    body: 'Hola {{1}}, tu kit gratis de 5 productos sigue pendiente de verificación. Con una foto de tu negocio lo dejamos listo.',
    vars: ['name'],
    samples: ['María'],
    nudge: true,
  },
  M3: {
    template: 'b2b_m3_cierre',
    category: 'UTILITY',
    body: 'Hola {{1}}, cerramos tu solicitud por ahora. Si todavía quieres el kit para {{2}}, respóndenos aquí y la reabrimos.',
    vars: ['name', 'business'],
    samples: ['María', 'Peluquería María'],
    nudge: true,
  },
  M4: {
    // Approval can come days after their last message, when only a template gets through.
    template: 'b2b_m4_verificado',
    category: 'UTILITY',
    body: '¡Negocio verificado! Elige los 5 productos de tu kit y confírmanos la dirección de envío. Llega en 48–72 h.',
    vars: [],
    samples: [],
  },
  M5: {
    template: 'b2b_m5_kit_enviado',
    category: 'UTILITY',
    body: 'Tu kit ya va en camino. Seguimiento: {{1}} Si necesitas algo, escríbenos por aquí.',
    vars: ['tracking'],
    samples: ['https://www.correos.es/seguimiento'],
  },
  M6_SAL: {
    template: 'b2b_m6_opinion_salon',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis probado los productos en el salón? ¿Cuál os ha gustado más?',
    vars: ['name'],
    samples: ['María'],
  },
  M6_TIE: {
    template: 'b2b_m6_opinion_tienda',
    category: 'MARKETING',
    body: 'Hola {{1}}, ¿ya habéis visto los productos? ¿Cuáles encajan mejor en tu tienda?',
    vars: ['name'],
    samples: ['María'],
  },
  M7: {
    template: 'b2b_m7_primer_pedido',
    category: 'MARKETING',
    body: `En tu primer pedido tienes un 60% de descuento en todo el catálogo, sin mínimo ni máximo. Abre tu cuenta mayorista aquí: ${OFFER.accountUrl}. Después dinos qué productos quieres y te preparamos el pedido.`,
    vars: [],
    samples: [],
  },
  M8: {
    template: 'b2b_m8_alta_mapa',
    category: 'UTILITY',
    body: `¡Gracias por tu primer pedido! Rellena esta ficha y publicamos tu negocio en el mapa oficial: ${OFFER.mapUrl}. Si tienes dudas, escríbenos por aquí.`,
    vars: [],
    samples: [],
  },
  M8B: {
    template: 'b2b_m8b_lista_espera',
    category: 'UTILITY',
    body: '¡Gracias por tu primer pedido! En tu código postal ya hay un punto oficial en el mapa, así que te apuntamos en la lista de espera. Tus condiciones de compra son las mismas.',
    vars: [],
    samples: [],
  },
  W1: {
    template: 'b2b_w1_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, soy el asistente virtual de Don Cabello. Gracias por tu interés en distribuir la marca. ¿Qué día te viene bien una llamada corta para conocer {{2}} y tu zona de trabajo?',
    vars: ['name', 'business'],
    samples: ['Carlos', 'Distribuciones Carlos'],
  },
  W2: {
    template: 'b2b_w2_distribuidor',
    category: 'UTILITY',
    body: 'Hola {{1}}, ¿prefieres que te enviemos primero información de la gama por aquí?',
    vars: ['name'],
    samples: ['Carlos'],
    nudge: true,
  },
}

/** Internal alert to the owner's own phone. Never sent to a lead. */
export const ALERT_TEMPLATE = {
  name: 'b2b_aviso_equipo',
  category: 'UTILITY' as const,
  body: 'Aviso B2B: {{1}} necesita una persona. Motivo: {{2}}. Resumen: {{3}}. Abre el chat en Wasify para responder.',
  samples: ['Peluquería María', 'pide una llamada', 'Quiere hablar de precios'],
}

/** M6 is worded per segment; every other kind is its own definition. */
export function messageFor(kind: string, segment: Segment | null): MessageDef | null {
  if (kind === 'M6') return MESSAGES[segment === 'TIE' ? 'M6_TIE' : 'M6_SAL']
  return MESSAGES[kind] ?? null
}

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
    .map((m) => ({ name: m.template!, category: m.category, body_text: m.body, samples: m.samples }))
  rows.push({
    name: ALERT_TEMPLATE.name,
    category: ALERT_TEMPLATE.category,
    body_text: ALERT_TEMPLATE.body,
    samples: ALERT_TEMPLATE.samples,
  })
  return rows
}
