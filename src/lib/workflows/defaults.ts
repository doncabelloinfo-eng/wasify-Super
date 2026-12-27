import { MESSAGES, type StageKey } from '@/lib/b2b/facts'
import type { Branch, FlowNode, NodeConfig, Rule, TriggerConfig, TriggerType } from './model'

/**
 * Ready-made workflows. Installing them makes copies that belong to the
 * account: change, switch off or delete them like any other.
 */

export type Ready = {
  id: string
  group: 'Lead journey' | 'Chat'
  name: string
  about: string
  trigger_type: TriggerType
  trigger_config: TriggerConfig
  nodes: FlowNode[]
}

const is = (field: Rule['field'], ...values: string[]): Rule => ({ field, values })
const not = (field: Rule['field'], ...values: string[]): Rule => ({ field, values, not: true })
const step = (key: string, type: FlowNode['type'], config: NodeConfig): FlowNode => ({ key, type, config })
/** One of our own texts. Its fixed name, the same for every wording of it, keeps it to once per lead. */
const say = (message: keyof typeof MESSAGES & string, next?: string, more: NodeConfig = {}): FlowNode => {
  const m = MESSAGES[message]
  return step(message.toLowerCase(), 'template', { template_name: m.template, template_language: 'es', subject: m.subject, key: message.replace(/_(SAL|TIE|DIS)$/, ''), ...(m.nudge ? { nudge: true } : {}), ...more, next })
}
const wait = (key: string, amount: number, unit: 'hours' | 'days', next: string, until: 'time' | 'reply' = 'time') => step(key, 'wait', { amount, unit, until, next })
const move = (key: string, stage: StageKey, next?: string) => step(key, 'stage', { stage, next })
const branch = (id: string, name: string, next: string | undefined, ...rules: Rule[]): Branch => ({ id, name, rules, next })

const beforeFirstOrder = not('stage', 'primer_pedido', 'activo')

export const READY: Ready[] = [
  {
    id: 'new-lead', group: 'Lead journey', name: 'New lead: welcome and reminders',
    about: 'Welcome message, two reminders, then the lead is closed. An answer stops the reminders.',
    trigger_type: 'lead_created', trigger_config: { exits: ['verificado'] },
    nodes: [
      step('who', 'if', {
        branches: [
          branch('dis', 'Distributor', 'w1', is('segment', 'DIS')),
          branch('shop', 'Kit inside the first order', 'm1_tie', is('kit', 'with_first_order')),
          branch('nokit', 'No free kit', 'tell', is('kit', 'none')),
        ],
        next: 'm1',
      }),
      say('W1', 'dis_stage', { any_hour: true }),
      move('dis_stage', 'contactado', 'dis_wait'),
      wait('dis_wait', 24, 'hours', 'w2', 'reply'),
      say('W2'),
      say('M1_TIE', 'shop_goto', { any_hour: true }),
      step('shop_goto', 'goto', { next: 'contacted' }),
      step('tell', 'notify', { text: 'There is no free kit for this type of business, so no welcome message was sent. Write to them.' }),
      say('M1', 'contacted', { any_hour: true }),
      move('contacted', 'contactado', 'wait1'),
      wait('wait1', 24, 'hours', 'm2', 'reply'),
      say('M2', 'wait2'),
      wait('wait2', 48, 'hours', 'm3', 'reply'),
      say('M3', 'closed'),
      move('closed', 'sin_respuesta'),
    ],
  },
  {
    id: 'verified', group: 'Lead journey', name: 'Verified: choose the products',
    about: 'Asks for the kit products, or for the first order when the kit travels inside it.',
    trigger_type: 'stage', trigger_config: { stage: 'verificado', exits: ['kit_enviado'] },
    nodes: [
      step('kit', 'if', {
        branches: [
          branch('shop', 'Kit inside the first order', 'm4_tie', is('kit', 'with_first_order'), not('account', 'open')),
          branch('salon', 'Kit without an order', 'm4', is('kit', 'without_order')),
        ],
      }),
      say('M4_TIE'),
      say('M4'),
    ],
  },
  {
    id: 'kit-sent', group: 'Lead journey', name: 'Kit sent: tracking link',
    about: 'Sends the tracking link of the parcel.',
    trigger_type: 'stage', trigger_config: { stage: 'kit_enviado', rules: [not('kit', 'none'), is('tracking', 'yes')], exits: ['kit_recibido'] },
    nodes: [say('M5')],
  },
  {
    id: 'kit-received', group: 'Lead journey', name: 'Kit received: opinion, then the first order',
    about: 'Asks what they think after 3 days, and offers the first order 4 days later.',
    trigger_type: 'stage', trigger_config: { stage: 'kit_recibido', rules: [not('kit', 'none')], exits: ['primer_pedido'] },
    nodes: [
      wait('wait3', 3, 'days', 'who'),
      step('who', 'if', { branches: [branch('shop', 'Shop', 'm6_tie', is('segment', 'TIE'))], next: 'm6_sal' }),
      say('M6_TIE', 'shop_goto', { optional: true }),
      step('shop_goto', 'goto', { next: 'own' }),
      say('M6_SAL', 'own', { optional: true }),
      step('own', 'if', { branches: [branch('shop', 'Kit inside the first order', undefined, is('kit', 'with_first_order'))], next: 'wait4' }),
      wait('wait4', 4, 'days', 'account'),
      step('account', 'if', {
        branches: [
          branch('open', 'Account is open', 'm9', is('account', 'open')),
          branch('none', 'No account yet', 'm7', is('account', 'none'), is('stage', 'kit_recibido')),
        ],
      }),
      say('M9', 'to_account'),
      move('to_account', 'cuenta'),
      say('M7'),
    ],
  },
  {
    id: 'account-open', group: 'Lead journey', name: 'Wholesale account opens',
    about: 'Tells them the account works. A salon that still waits for its kit hears it after the kit.',
    trigger_type: 'account_open', trigger_config: { exits: ['primer_pedido'] },
    nodes: [
      step('who', 'if', {
        branches: [
          branch('dis', 'Distributor', 'm9_dis', is('segment', 'DIS'), beforeFirstOrder),
          branch('shop', 'Kit inside the first order', 'm9_tie', is('kit', 'with_first_order'), beforeFirstOrder),
          branch('nokit', 'No free kit', 'to_m9', is('kit', 'none'), beforeFirstOrder),
          branch('salon', 'Has the kit already', 'm9', is('kit', 'without_order'), is('stage', 'kit_recibido', 'cuenta')),
        ],
      }),
      say('M9_DIS'),
      say('M9_TIE'),
      step('to_m9', 'goto', { next: 'm9' }),
      say('M9'),
    ],
  },
  {
    id: 'first-order', group: 'Lead journey', name: 'First order: the map',
    about: 'Thanks them and asks for their map listing, or puts them on the waiting list.',
    trigger_type: 'stage', trigger_config: { stage: 'primer_pedido', rules: [not('segment', 'DIS')] },
    nodes: [
      step('zone', 'if', { branches: [branch('taken', 'Area is taken', 'm8b', is('zone', 'taken'))], next: 'm8' }),
      say('M8B'),
      say('M8'),
    ],
  },
  {
    id: 'shop-opinion', group: 'Lead journey', name: 'First order of a shop: opinion',
    about: 'The kit came inside the order, so the question about it comes a week later.',
    trigger_type: 'stage', trigger_config: { stage: 'primer_pedido', rules: [is('segment', 'TIE'), is('kit', 'with_first_order')], exits: ['activo'] },
    nodes: [wait('wait7', 7, 'days', 'm6_tie'), say('M6_TIE')],
  },
  {
    id: 'reorder', group: 'Lead journey', name: 'Reorder after 30 days',
    about: 'Every paid order starts the 30 days again.',
    trigger_type: 'order_paid', trigger_config: { restart: true },
    nodes: [wait('wait30', 30, 'days', 'm10'), say('M10')],
  },
  {
    id: 'faq-menu', group: 'Chat', name: 'Welcome with buttons',
    about: 'Greets somebody who writes for the first time and lets them choose.',
    trigger_type: 'first_message', trigger_config: {},
    nodes: [
      step('ask', 'buttons', {
        body: '¡Hola {{first_name}}! Gracias por escribir a {{brand}}. ¿En qué te ayudamos?',
        buttons: [{ id: 'kit', title: 'Kit gratis', next: 'kit_text' }, { id: 'order', title: 'Hacer un pedido', next: 'order_tell' }, { id: 'person', title: 'Hablar con alguien', next: 'person_tell' }],
      }),
      step('kit_text', 'message', { body: 'El kit lleva {{kit_items}} productos que eliges tú. ¿Qué tipo de negocio tienes: salón, barbería o tienda?' }),
      step('order_tell', 'notify', { text: 'Wants to place an order.', next: 'order_text' }),
      step('order_text', 'message', { body: 'Perfecto. Dinos qué productos quieres y una persona del equipo te prepara el pedido.' }),
      step('person_tell', 'notify', { text: 'Wants to talk to a person.', next: 'person_text' }),
      step('person_text', 'message', { body: 'Claro. Una persona del equipo te escribe por aquí en cuanto pueda.' }),
    ],
  },
]
