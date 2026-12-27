import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ config: {} as any, spent: 0, calls: [] as any[], notes: [] as string[], broken: false }))
vi.mock('@/lib/contacts', () => ({ notify: async (_db: any, _u: string, kind: string, text: string) => { store.notes.push(`${kind}: ${text}`) } }))
vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: () => ({
    rpc: async (_name: string, p: any) => {
      if (store.broken) return { data: null, error: { message: 'no such function' } }
      store.calls.push(p); store.spent += p.p_cost
      return { data: store.spent, error: null }
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...store.config } }) }) }),
      upsert: async () => ({ error: null }),
      update: (patch: any) => {
        const write = () => { Object.assign(store.config, patch) }
        return { eq: () => ({
          then: (done: any) => { write(); done({ error: null }) },
          or: () => ({ select: async () => {
            const { ai_credit_cycle: c, ai_credit_level: l = 0 } = store.config
            if (c && c === patch.ai_credit_cycle && l >= patch.ai_credit_level) return { data: [] }
            write()
            return { data: [{ user_id: 'u' }] }
          } }),
        }) }
      },
    }),
  }),
}))

import { creditRefused, cycleOf, priceOf, recordSpend, spendLevel } from '@/lib/ai/spend'

const tokens = (input_tokens: number, output_tokens = 0, written = 0, cached = 0) =>
  ({ input_tokens, output_tokens, cache_creation_input_tokens: written, cache_read_input_tokens: cached })
const M = 1_000_000

describe('what a call costs', () => {
  it('follows the price list, cache included', () => {
    expect(priceOf('claude-sonnet-5-6', tokens(M))).toBeCloseTo(2)
    expect(priceOf('claude-sonnet-5-6', tokens(0, M))).toBeCloseTo(10)
    expect(priceOf('claude-sonnet-5-6', tokens(0, 0, M))).toBeCloseTo(2.5)
    expect(priceOf('claude-sonnet-5-6', tokens(0, 0, 0, M))).toBeCloseTo(0.1)
    // The worked example on the pricing page, without the session fee.
    expect(priceOf('claude-opus-5-6', tokens(10_000, 15_000, 0, 40_000))).toBeCloseTo(0.348)
  })
  it('knows the higher price of a long Haiku prompt and names with a date', () => {
    expect(priceOf('claude-haiku-5-5', tokens(100_000))).toBeCloseTo(0.01)
    expect(priceOf('claude-haiku-5-5', tokens(200_000))).toBeCloseTo(0.1)
    expect(priceOf('claude-haiku-4-5-20251001', tokens(M))).toBeCloseTo(1)
  })
  it('does not guess the price of a model it does not know', () => {
    expect(priceOf('claude-sonnet-5-7', tokens(M))).toBeNull()
  })
})

describe('the month of the credit', () => {
  const on = (day: number, now: string) => cycleOf(day, new Date(now))
  it('starts on the day the credit comes', () => {
    expect(on(1, '2026-12-26T12:00:00Z')).toEqual({ from: '2026-12-01', renews: '2027-01-01' })
    expect(on(14, '2026-12-13T23:59:00Z')).toEqual({ from: '2026-11-14', renews: '2026-12-14' })
    expect(on(14, '2026-12-14T00:00:00Z')).toEqual({ from: '2026-12-14', renews: '2027-01-14' })
    expect(on(20, '2027-01-05T00:00:00Z')).toEqual({ from: '2026-12-20', renews: '2027-01-20' })
  })
  it('takes the last day of a shorter month', () => {
    expect(on(31, '2027-02-27T12:00:00Z')).toEqual({ from: '2027-01-31', renews: '2027-02-28' })
    expect(on(31, '2027-02-28T12:00:00Z')).toEqual({ from: '2027-02-28', renews: '2027-03-31' })
    expect(on(30, '2028-02-29T12:00:00Z')).toEqual({ from: '2028-02-29', renews: '2028-03-30' })
  })
})

describe('alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00Z') })
    Object.assign(store, { config: { ai_credit: 200, ai_credit_day: 14 }, spent: 0, calls: [], notes: [], broken: false })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
  const spend = (dollars: number) => recordSpend('u', 'claude-sonnet-5-6', tokens(dollars * M / 2))

  it('has two lines: a fifth left, nothing left', () => {
    expect([200, 40, 39.99, 0.01, 0, -3].map((left) => spendLevel(left, 200))).toEqual([0, 0, 1, 1, 2, 2])
  })
  it('speaks once per line, and again in the next month', async () => {
    await spend(100); expect(store.notes).toEqual([])
    await spend(70); await spend(5)
    expect(store.notes).toEqual(['warning: Only $30.00 of the $200 Claude credit is left. The next credit comes on 14 January.'])
    await spend(30); await spend(1)
    expect(store.notes).toHaveLength(2)
    expect(store.notes[1]).toMatch(/^error: The \$200 of Claude credit for this month is used up/)
    vi.setSystemTime(new Date('2027-01-14T08:00:00Z')); store.spent = 0
    await spend(1); expect(store.notes).toHaveLength(2)
    await spend(165); expect(store.notes).toHaveLength(3)
    expect(store.calls.at(-1).p_from).toBe('2027-01-14')
  })
  it('believes Claude when it refuses, and an answer after that', async () => {
    await creditRefused('u'); await creditRefused('u')
    expect(store.notes).toHaveLength(1)
    expect(store.notes[0]).toContain('Claude has no credit left')
    expect(store.config).toMatchObject({ ai_credit_level: 2, ai_credit_cycle: '2026-12-14' })
    await spend(1)
    expect(store.config.ai_credit_level).toBe(0)
  })
  it('counts a model without a price as such, and never throws', async () => {
    await recordSpend('u', 'claude-next', tokens(M))
    expect(store.calls[0]).toMatchObject({ p_cost: 0, p_unpriced: 1, p_input: M })
    store.broken = true
    await expect(spend(1)).resolves.toBeUndefined()
  })
})
