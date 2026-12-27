import { runFlowForInbound } from '@/lib/workflows/engine'
import { runAutomationsForInbound } from './automations'
import { runChatbotForInbound } from './chatbot'
import { handleCodReply } from './cod'
import { handleRecoveryOptOut } from './recovery'
import type { InboundCtx } from './types'

const HANDLERS = {
  optOut: handleRecoveryOptOut,
  cod: handleCodReply,
  flow: runFlowForInbound,
  automations: runAutomationsForInbound,
  chatbot: runChatbotForInbound,
}

export type InboundHandlers = { [K in keyof typeof HANDLERS]: (ctx: InboundCtx) => Promise<unknown> }

export type InboundOutcome = 'opted_out' | 'cod' | 'flow' | 'automation' | 'chatbot' | 'none'

/**
 * Decide who answers an inbound message. At most ONE handler may.
 *
 * Order matters:
 *   1. STOP / BAJA — before anything that could write back. If the check
 *      itself fails we stay silent: a missed reply is recoverable, messaging
 *      someone who just said stop is not.
 *   2. COD yes/no — transactional, so it still runs for someone who opted
 *      out, and it owns the message when it recognises the answer.
 *   3. Flow, then automations, then the chatbot / AI agent — the first one
 *      that replies ends the chain. An automation that only tags or assigns
 *      has not replied, so the chatbot still gets its turn.
 *
 * One handler throwing never stops the next.
 */
export async function dispatchInbound(
  ctx: InboundCtx,
  handlers: InboundHandlers = HANDLERS
): Promise<InboundOutcome> {
  const attempt = async (name: keyof InboundHandlers, onError: boolean): Promise<boolean> => {
    try {
      return (await handlers[name](ctx)) === true
    } catch (e) {
      console.error(`[inbound] ${name} failed`, e)
      return onError
    }
  }

  const optedOut = await attempt('optOut', true)
  const codAnswered = await attempt('cod', false)

  if (optedOut) return 'opted_out'
  if (codAnswered) return 'cod'
  if (await attempt('flow', false)) return 'flow'

  // An automation can reply and THEN throw, so trust the claim on the context
  // as well as the return value.
  ctx.reply = { by: null }
  if ((await attempt('automations', false)) || ctx.reply.by) return 'automation'

  return (await attempt('chatbot', false)) ? 'chatbot' : 'none'
}
