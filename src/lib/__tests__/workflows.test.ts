import { describe, expect, it } from 'vitest'
import { baseKind, MESSAGES, templateDrafts, type StageKey } from '@/lib/b2b/facts'
import { DEFAULT_OFFER, kitRule, offerOf, readOffer, textConflicts, type Offer } from '@/lib/b2b/offer'
import { checkReply } from '@/lib/ai/guard'
import { toolsFor } from '@/lib/ai/tools'
import { systemPrompt } from '@/lib/ai/prompt'
import { READY } from '@/lib/workflows/defaults'
import { library, nodeOfJob, wordsOf } from '@/lib/workflows/message'
import {
  asTree, cleanNodes, closesAs, endsIt, exitsOf, insertAt, isMessage, matches, mayMove, newNode, preview, problems, removeStep, startsAtStage, stillLeads,
  type Facts, type Flow, type FlowNode, type TriggerType,
} from '@/lib/workflows/model'
import { readTrigger } from '@/lib/workflows/store'
import { countNumbers, toNamed, toNumbered, valuesFor } from '@/lib/workflows/vars'

const approved = templateDrafts().map((t) => ({ ...t, status: 'APPROVED' }))
const facts = (segment: Facts['segment'], more: Partial<Facts> = {}): Facts => ({
  segment, kit: kitRule(DEFAULT_OFFER, segment), stage: 'nuevo', replied: false, account: 'none', zone: 'unknown', source: 'meta_form', tracking: false, tags: [], ...more,
})
const node = (key: string, type: FlowNode['type'], config: FlowNode['config'] = {}): FlowNode => ({ key, type, config })

/** Everything the ready-made lead journey says to this lead when this happens: "M6 after 3 days". */
function said(f: Facts, trigger: TriggerType, stage?: StageKey): string[] {
  return READY.filter((r) => r.group === 'Lead journey' && r.trigger_type === trigger && r.trigger_config.stage === stage && matches(r.trigger_config.rules, f))
    .flatMap((r) => preview(r, f)).filter((s) => isMessage(s.node.type))
    .map((s) => `${s.node.config.key}${s.minutes ? ` ${s.minutes / 60}h` : ''}`)
}

describe('the ready-made lead journey', () => {
  it('is complete, and may go live once Meta has approved the texts', () => {
    for (const r of READY) expect(problems(r, approved, true), r.id).toEqual([])
    expect(new Set(READY.map((r) => r.id)).size).toBe(READY.length)
    for (const r of READY) expect(asTree(r.nodes), r.id).toEqual(r.nodes)
  })
  it('welcomes a lead, reminds twice, closes', () => {
    expect(said(facts('SAL'), 'lead_created')).toEqual(['M1', 'M2 24h', 'M3 72h'])
    expect(said(facts('TIE'), 'lead_created')).toEqual(['M1', 'M2 24h', 'M3 72h'])
    expect(said(facts('DIS'), 'lead_created')).toEqual(['W1', 'W2 24h'])
    expect(said(facts(null), 'lead_created')).toEqual(['M1', 'M2 24h', 'M3 72h'])
    const moves = preview(READY[0], facts('SAL')).filter((s) => s.node.type === 'stage').map((s) => s.node.config.stage)
    expect(moves).toEqual(['contactado', 'sin_respuesta'])
  })
  it('gives a shop the words of a shop', () => {
    const first = (s: Facts['segment']) => preview(READY[0], facts(s)).find((x) => isMessage(x.node.type))!.node.config.template_name
    expect(first('TIE')).toBe(MESSAGES.M1_TIE.template)
    expect(first('SAL')).toBe(MESSAGES.M1.template)
  })
  it('says nothing about a parcel before there is a tracking link', () => {
    expect(said(facts('SAL'), 'stage', 'kit_enviado')).toEqual([])
    expect(said(facts('SAL', { tracking: true }), 'stage', 'kit_enviado')).toEqual(['M5'])
  })
  it('leaves a distributor to a person', () => {
    expect(said(facts('DIS'), 'stage', 'verificado')).toEqual([])
    expect(said(facts('DIS', { tracking: true }), 'stage', 'kit_enviado')).toEqual([])
    expect(said(facts('DIS'), 'stage', 'primer_pedido')).toEqual([])
    expect(said(facts('DIS', { stage: 'verificado' }), 'account_open')).toEqual(['M9'])
  })
  it('offers what fits the account they have', () => {
    const at = (account: Facts['account']) => said(facts('SAL', { stage: 'kit_recibido', account }), 'stage', 'kit_recibido')
    expect(at('none')).toEqual(['M6 72h', 'M7 168h'])
    expect(at('requested')).toEqual(['M6 72h'])
    expect(at('open')).toEqual(['M6 72h', 'M9 168h'])
  })
  it('tells a salon about its account only once it has the kit', () => {
    expect(said(facts('SAL', { stage: 'verificado' }), 'account_open')).toEqual([])
    expect(said(facts('SAL', { stage: 'kit_recibido' }), 'account_open')).toEqual(['M9'])
    expect(said(facts('TIE', { stage: 'verificado' }), 'account_open')).toEqual(['M9'])
    expect(said(facts('SAL', { stage: 'activo' }), 'account_open')).toEqual([])
  })
  it('gives a shop its kit inside the first order, so asks its opinion after it', () => {
    expect(said(facts('TIE'), 'stage', 'verificado')).toEqual(['M4'])
    expect(said(facts('TIE', { account: 'open' }), 'stage', 'verificado')).toEqual([])
    expect(said(facts('TIE'), 'stage', 'primer_pedido')).toEqual(['M8', 'M6 168h'])
    expect(said(facts('SAL', { zone: 'taken' }), 'stage', 'primer_pedido')).toEqual(['M8B'])
    expect(said(facts('TIE'), 'order_paid')).toEqual(['M10 720h'])
  })
  it('promises no kit before the type of business is known', () => {
    expect(said(facts(null), 'stage', 'verificado')).toEqual([])
  })
  it('follows the kit rule of the settings', () => {
    const offer: Offer = { ...DEFAULT_OFFER, kit: { SAL: 'with_first_order', TIE: 'none', DIS: 'none' } }
    const of = (s: 'SAL' | 'TIE', more: Partial<Facts> = {}) => facts(s, { kit: kitRule(offer, s), ...more })
    expect(preview(READY[0], of('SAL')).find((x) => isMessage(x.node.type))!.node.config.template_name).toBe(MESSAGES.M1_TIE.template)
    expect(said(of('TIE'), 'lead_created')).toEqual([])
    expect(said(of('TIE', { tracking: true }), 'stage', 'kit_enviado')).toEqual([])
  })
  it('uses names that keep a message to once per lead', () => {
    for (const r of READY) for (const n of r.nodes) if (n.type === 'template') expect(n.config.key).toMatch(/^[MW]\d+B?$/)
    expect(baseKind('E:M1')).toBe('M1')
  })
})

describe('conditions', () => {
  it('needs all of them, or one with "any"', () => {
    const rules = [{ field: 'segment' as const, values: ['SAL'] }, { field: 'stage' as const, values: ['activo'] }]
    expect(matches(rules, facts('SAL'))).toBe(false)
    expect(matches(rules, facts('SAL'), true)).toBe(true)
    expect(matches([], facts('SAL'))).toBe(true)
  })
  it('counts what is not known as an answer of its own', () => {
    expect(matches([{ field: 'segment', values: ['unknown'] }], facts(null))).toBe(true)
    expect(matches([{ field: 'segment', not: true, values: ['DIS'] }], facts(null))).toBe(true)
  })
  it('asks again before a message goes out', () => {
    const nodes = READY[0].nodes
    expect(stillLeads(nodes, 'who', 'm1', facts('SAL'))).toBe(true)
    expect(stillLeads(nodes, 'who', 'm1', facts('TIE'))).toBe(false)
    expect(stillLeads(nodes, null, 'm1', facts('TIE'))).toBe(true)
  })
  it('never moves a lead back, but closes it from anywhere', () => {
    expect(mayMove('nuevo', 'contactado')).toBe(true)
    expect(mayMove('verificado', 'contactado')).toBe(false)
    expect(mayMove('activo', 'sin_respuesta')).toBe(true)
    expect(mayMove('sin_respuesta', 'contactado')).toBe(false)
  })
  it('ends early at the chosen stage or a later one', () => {
    expect(endsIt(['verificado'], { stage: 'contactado' })).toBe(false)
    expect(endsIt(['verificado'], { stage: 'verificado' })).toBe(true)
    expect(endsIt(['verificado'], { stage: 'activo' })).toBe(true)
    expect(endsIt(['reply'], { stage: 'activo' })).toBe(false)
    expect(endsIt(['account_open'], { account_open: true })).toBe(true)
  })
  it('does not start a draft', () => {
    const flow = { ...READY[1], id: 'x', status: 'draft' } as Flow
    expect(startsAtStage(flow, 'verificado', facts('SAL'))).toBe(false)
    expect(startsAtStage({ ...flow, status: 'review' }, 'verificado', facts('SAL'))).toBe(true)
  })
})

describe('drawing a workflow', () => {
  const line = [node('a', 'notify', { text: 'x', next: 'b' }), node('b', 'notify', { text: 'y' })]
  it('puts a step between two others, and first', () => {
    const c = node('c', 'end')
    const between = insertAt(line, { from: 'a', exit: 'next' }, node('n', 'wait', { amount: 1 }))
    expect(between.find((n) => n.key === 'a')!.config.next).toBe('n')
    expect(between.find((n) => n.key === 'n')!.config.next).toBe('b')
    expect(insertAt(line, null, node('n', 'wait')).map((n) => n.key)).toEqual(['n', 'a', 'b'])
    // What came after an End can never be reached any more.
    expect(insertAt(line, { from: 'a', exit: 'next' }, c).map((n) => n.key)).toEqual(['a', 'c'])
  })
  it('keeps what followed in the first branch of a new If / else', () => {
    const fork = newNode('if')
    const out = insertAt(line, { from: 'a', exit: 'next' }, fork)
    expect(exitsOf(out.find((n) => n.key === fork.key)!).map((e) => e.next)).toEqual(['b', undefined])
  })
  it('closes the gap when a step goes, and takes the branches of a fork along', () => {
    expect(removeStep(line, 'a').map((n) => n.key)).toEqual(['b'])
    expect(removeStep(line, 'b')[0].config.next).toBeUndefined()
    const fork = [node('f', 'if', { branches: [{ id: 'x', name: 'X', rules: [], next: 'a' }] }), ...line]
    expect(removeStep(fork, 'f')).toEqual([])
    expect(removeStep([node('s', 'notify', { next: 'f' }), ...fork], 'f').map((n) => n.key)).toEqual(['s'])
  })
  it('turns a web into a tree with jumps', () => {
    const web = [node('f', 'if', { branches: [{ id: 'x', name: 'X', rules: [], next: 'a' }], next: 'a' }), ...line]
    const tree = asTree(web)
    const jump = tree.find((n) => n.type === 'goto')!
    expect(jump.config.next).toBe('a')
    expect(tree.find((n) => n.key === 'f')!.config.next).toBe(jump.key)
    expect(asTree(tree)).toEqual(tree)
  })
  it('refuses steps it does not know, and drops those nothing leads to', () => {
    expect(() => cleanNodes([{ key: 'a', type: 'shell', config: {} }])).toThrow(/Unknown step/)
    expect(() => cleanNodes([{ key: 'a', type: 'end' }, { key: 'a', type: 'end' }])).toThrow()
    expect(() => cleanNodes([{ key: '../x', type: 'end' }])).toThrow()
    expect(cleanNodes([...line, node('lost', 'end')]).map((n) => n.key)).toEqual(['a', 'b'])
  })
})

describe('is a workflow finished', () => {
  const flow = (nodes: FlowNode[], trigger_type: TriggerType = 'lead_created') => ({ trigger_type, trigger_config: {}, nodes })
  const wrong = (nodes: FlowNode[], live = false, trigger?: TriggerType, templates: any[] = approved) => problems(flow(nodes, trigger), templates, live).map((i) => i.message).join(' | ')

  it('names what is missing at every step', () => {
    expect(wrong([])).toMatch(/first step/)
    expect(wrong([node('a', 'message')])).toMatch(/text is empty/)
    expect(wrong([node('a', 'wait')])).toMatch(/how long/)
    expect(wrong([newNode('if')])).toMatch(/without a value/)
    expect(wrong([node('a', 'template', { template_name: 'gone' })])).toMatch(/no longer exists/)
    expect(wrong([node('a', 'notify', { text: 'x', next: 'ghost' })])).toMatch(/next step is missing/)
    expect(problems({ trigger_type: 'stage', trigger_config: {}, nodes: [node('a', 'end')] }, [], false)[0].message).toMatch(/stage/)
  })
  it('asks for the approval of Meta only to go live, and accepts the old text meanwhile', () => {
    const t = [{ name: 'b2b_x_v2', status: 'PENDING', body_text: 'Hola' }, { name: 'b2b_x', status: 'APPROVED', body_text: 'Hola' }]
    const step = [node('a', 'template', { template_name: 'b2b_x_v2' })]
    expect(wrong(step, false, undefined, t)).toBe('')
    expect(wrong(step, true, undefined, t)).toMatch(/not approved/)
    expect(wrong([node('a', 'template', { template_name: 'b2b_x_v2', previous: 'b2b_x' })], true, undefined, t)).toBe('')
  })
  it('refuses a blank nobody explained, and a picture', () => {
    const t = [{ name: 'promo', status: 'APPROVED', body_text: 'Hola {{1}}, hoy {{2}}' }, { name: 'pic', status: 'APPROVED', body_text: 'Hola', header_type: 'image' }]
    expect(wrong([node('a', 'template', { template_name: 'promo' })], false, undefined, t)).toMatch(/blank/)
    expect(wrong([node('a', 'template', { template_name: 'promo', vars: ['first_name', 'brand'] })], false, undefined, t)).toBe('')
    expect(wrong([node('a', 'template', { template_name: 'pic' })], false, undefined, t)).toMatch(/picture/)
  })
  it('finds a circle without a wait', () => {
    const circle = (type: FlowNode['type']) => [node('a', type, { text: 'x', amount: 1, next: 'g' }), node('g', 'goto', { next: 'a' })]
    expect(wrong(circle('notify'))).toMatch(/circles/)
    expect(wrong(circle('wait'))).toBe('')
  })
  it('keeps chat steps in chats and email with leads', () => {
    expect(wrong([node('a', 'buttons', { body: 'x', buttons: [{ id: '1', title: 'Sí' }] })])).toMatch(/Buttons only work/)
    expect(wrong([node('a', 'email', { subject: 'x', body: 'y' })], false, 'first_message')).toMatch(/Email only/)
  })
})

describe('the words of a message', () => {
  it('goes from names to numbers and back', () => {
    const { body, vars, unknown } = toNumbered('Hola {{first_name}}, {{ brand }} y {{first_name}}')
    expect(body).toBe('Hola {{1}}, {{2}} y {{3}}')
    expect(vars).toEqual(['first_name', 'brand', 'first_name'])
    expect(unknown).toEqual([])
    expect(toNamed(body, vars)).toBe('Hola {{first_name}}, {{brand}} y {{first_name}}')
    expect(toNumbered('Hola {{apellido}}').unknown).toEqual(['apellido'])
    expect(countNumbers('{{1}} {{3}}')).toBe(3)
  })
  it('sends the approved text while a new one waits', () => {
    const lib = library([
      { name: 'x_v2', status: 'PENDING', body_text: 'Nuevo {{1}}', vars: ['brand'] },
      { name: 'x', status: 'APPROVED', body_text: 'Viejo {{1}}', vars: ['first_name'] },
    ])
    const values = valuesFor(null, 'ana', DEFAULT_OFFER)
    const step = node('a', 'template', { template_name: 'x_v2', previous: 'x' })
    expect(wordsOf(step, lib, values)!.template).toMatchObject({ name: 'x', params: ['Ana'], text: 'Viejo Ana' })
    lib.x_v2.status = 'APPROVED'
    expect(wordsOf(step, lib, values)!.template).toMatchObject({ name: 'x_v2', params: ['Don Cabello'] })
  })
  it('knows the step of a queued message, also of one from before there were workflows', () => {
    const flow = { id: 'f', name: 'F', status: 'active', trigger_type: 'lead_created', trigger_config: {}, nodes: [node('a', 'message', { body: 'x' })] } as Flow
    expect(nodeOfJob({ kind: 'F-a', payload: { flow_id: 'f', node: 'a' } }, [flow], 'SAL')?.key).toBe('a')
    expect(nodeOfJob({ kind: 'F-a', payload: { flow_id: 'f', node: 'gone' } }, [flow], 'SAL')).toBeNull()
    expect(nodeOfJob({ kind: 'M4' }, [], 'TIE')?.config.template_name).toBe(MESSAGES.M4_TIE.template)
  })
})

describe('the offer in the settings', () => {
  it('fills up what was never saved', () => {
    expect(offerOf(null)).toEqual(DEFAULT_OFFER)
    expect(offerOf({ offer: { kitItems: 3, kit: { SAL: 'none', TIE: 'nonsense' } } })).toMatchObject({ kitItems: 3, kit: { SAL: 'none', TIE: 'with_first_order', DIS: 'none' }, brand: 'Don Cabello' })
  })
  it('takes its own values back and refuses bad ones', () => {
    expect(readOffer(DEFAULT_OFFER)).toEqual(DEFAULT_OFFER)
    expect(readOffer({ ...DEFAULT_OFFER, site: 'https://www.Shop.com/x' }).site).toBe('shop.com')
    for (const bad of [{ brand: ' ' }, { site: 'shop' }, { accountUrl: 'javascript:alert(1)' }, { kitItems: 2.5 }, { firstOrderDiscount: 101 }, { kitMaxValue: '' }, { kit: { SAL: 'x' } }, { ladder: [{ units: '3', pct: 0 }] }]) {
      expect(() => readOffer({ ...DEFAULT_OFFER, ...bad }), JSON.stringify(bad)).toThrow()
    }
  })
  it('tells which texts no longer fit', () => {
    for (const t of templateDrafts()) expect(textConflicts(t.body_text, DEFAULT_OFFER), t.name).toEqual([])
    const offer = { ...DEFAULT_OFFER, firstOrderDiscount: 50, kitItems: 3 }
    expect(textConflicts(MESSAGES.M9_TIE.body, offer)).toEqual(['60%', '5 productos'])
  })
  it('reaches the AI agent and the check of its answers', () => {
    const offer: Offer = { ...DEFAULT_OFFER, brand: 'Otra Marca', site: 'otra.es', accountUrl: 'https://otra.es/cuenta', mapUrl: '', emailClosing: '', firstOrderDiscount: 25, kit: { SAL: 'none', TIE: 'none', DIS: 'none' } }
    const prompt = systemPrompt({ offer })
    expect(prompt).toContain('Otra Marca')
    expect(prompt).not.toMatch(/Don Cabello|doncabello|60%/)
    // Reports to the team come in the language the team reads.
    expect(JSON.stringify(toolsFor('Italiano'))).toContain('Italiano')
    expect(JSON.stringify(toolsFor('Italiano'))).not.toMatch(/urdu/i)
    const check = (text: string, o?: Offer) => checkReply({ segment: 'SAL', toolAmounts: [], introduced: true, text, ...(o ? { offer: o } : {}) } as any)
    expect(check('En tu primer pedido tienes un 25% de descuento.', offer)).toEqual([])
    expect(check('En tu primer pedido tienes un 60% de descuento.', offer).length).toBeGreaterThan(0)
  })
})

describe('what starts a workflow', () => {
  it('keeps only what belongs to it', () => {
    expect(readTrigger({ trigger_type: 'stage', trigger_config: { stage: 'verificado', evil: 1, exits: ['activo', 'x'], rules: [{ field: 'segment', values: ['SAL'] }, { field: 'nope', values: [] }] } }))
      .toEqual({ trigger_type: 'stage', trigger_config: { stage: 'verificado', exits: ['activo'], rules: [{ field: 'segment', values: ['SAL'] }] } })
    expect(() => readTrigger({ trigger_type: 'cron' })).toThrow()
    for (const r of READY) expect(readTrigger(r).trigger_config, r.id).toEqual(r.trigger_config)
  })
  it('takes no broken condition from a file', () => {
    const [n] = cleanNodes([{ key: 'a', type: 'if', config: { branches: [{ rules: [{ field: 'x' }, { field: 'tag' }] }, null] } }])
    expect(n.config.branches).toMatchObject([{ name: '', rules: [{ field: 'tag', values: [] }] }])
    for (const r of READY) expect(cleanNodes(JSON.parse(JSON.stringify(r.nodes))), r.id).toEqual(JSON.parse(JSON.stringify(r.nodes)))
  })
})

describe('the message that closes a lead', () => {
  const nodes = [
    node('bye', 'template', { next: 'tag' }), node('tag', 'tag', { next: 'lost' }), node('lost', 'stage', { stage: 'sin_respuesta' }),
    node('hello', 'template', { next: 'pause' }), node('pause', 'wait', { next: 'lost' }), node('round', 'goto', { next: 'round' }),
  ]
  it('is known by what comes right after it', () => {
    expect(closesAs(nodes, 'tag')).toBe('sin_respuesta')
    expect(closesAs(nodes, 'pause')).toBeNull()
    expect(closesAs(nodes, undefined)).toBeNull()
    expect(closesAs(nodes, 'round')).toBeNull()
  })
  it('is the last one of the ready-made journey, and no other', () => {
    const { nodes: all } = READY.find((r) => r.id === 'new-lead')!
    const closing = all.filter((n) => isMessage(n.type) && closesAs(all, n.config.next)).map((n) => n.config.key)
    expect([...new Set(closing)].sort()).toEqual(['M3'])
  })
})
