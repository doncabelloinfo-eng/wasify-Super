import { converse } from './agent'
import { claudeProblem, explainVoice, summarize, writeFor } from './assist'
import { conversationBrief, systemPrompt, type HistoryMessage } from './prompt'
import type { ToolState } from './tools'
import { DEFAULT_OFFER, type Offer } from '@/lib/b2b/offer'

/**
 * Asks Claude for everything the app uses it for, about a salon that does not
 * exist. Nothing about a contact is read, saved or sent: this answers "does
 * the key work, and does the answer make sense". Only the cost is counted.
 */

export type SelfTest = { name: string; ok: boolean; asked: string; answer: string; ms: number }

const said = (id: string, sender_type: string, content: string, at: string): HistoryMessage & { status: string; is_internal_note: boolean } => ({
  id, sender_type, content_type: 'text', content, created_at: at, status: 'delivered', is_internal_note: false,
})
const FIRST = 'Hola, he visto vuestro anuncio. Tengo una peluquería en Valencia. ¿Cómo funciona lo del kit?'
const CHAT = [
  said('1', 'customer', FIRST, '2026-01-12T09:00:00Z'),
  said('2', 'agent', '¡Hola, Lucía! El kit lleva 5 productos para que los pruebes en tu salón.', '2026-01-12T09:05:00Z'),
  said('3', 'customer', 'Genial. ¿Y cuánto tarda en llegar? Me gustaría tenerlo antes del viernes.', '2026-01-12T09:07:00Z'),
]
const VOICE = 'Hola, soy Lucía de la peluquería. Quería saber cuánto cuestan 24 unidades de la cera y si llegan antes del viernes. Gracias.'
const TEAM = 'usko bolo ke kit 3 din mein pohanch jayegi, aur address bhej de'

/** Takes every write, holds nothing. */
function nowhere(): any {
  const chain: any = new Proxy(() => chain, {
    get: (_t, key) => (key === 'then' ? (done: (v: unknown) => void) => done({ data: null, error: null, count: 0 }) : chain),
    apply: () => chain,
  })
  return chain
}

export async function testClaude(userId: string, offer: Offer = DEFAULT_OFFER, now = new Date()): Promise<SelfTest[]> {
  const chat: any = { userId, contact: { name: 'Lucía' }, lead: null, messages: CHAT, olderMessages: 0, offer }
  const lead = { id: 'test', segment: 'SAL', stage: 'nuevo', verification: 'none', source: 'whatsapp', kit_products: [] }

  const one = async (name: string, asked: string, run: () => Promise<string>): Promise<SelfTest> => {
    const start = Date.now()
    try {
      return { name, asked, ok: true, answer: await run(), ms: Date.now() - start }
    } catch (e) {
      return { name, asked, ok: false, answer: claudeProblem(e), ms: Date.now() - start }
    }
  }

  return Promise.all([
    one('Voice message', VOICE, () => explainVoice(userId, VOICE, offer)),
    one('Chat summary', CHAT[2].content!, async () => {
      const s = await summarize(chat, now)
      return [s.new_message, s.summary, s.next_step].join('\n')
    }),
    one('AI writing', TEAM, async () => {
      const w = await writeFor(chat, { said: TEAM, channel: 'whatsapp', needsSubject: false }, now)
      return `${w.text}\n(${w.meaning})`
    }),
    one('AI agent', FIRST, async () => {
      const contact = { id: 'test', name: 'Lucía', phone: null, email: null }
      const state: ToolState = {
        db: nowhere(), userId, offer, contact, lead, conversationId: 'test', channel: 'whatsapp',
        amounts: [], handoff: null, optedOut: false, used: [], mediaRefs: [],
      }
      const out = await converse({
        system: systemPrompt({ offer }),
        content: [{ type: 'text', text: conversationBrief({ contact, lead, history: [], fresh: [CHAT[0]], channel: 'whatsapp', olderMessages: 0, now }) }],
        state, introduced: false,
        usage: { input_tokens: 0, output_tokens: 0, cached_tokens: 0 },
      })
      if (state.handoff) return `(handed over to the team: ${state.handoff.reason})`
      if (!out.ok) throw new Error(out.error)
      return out.text
    }),
  ])
}
