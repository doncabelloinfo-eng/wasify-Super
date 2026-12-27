import Anthropic from '@anthropic-ai/sdk'
import { creditRefused, recordSpend } from './spend'

/** Claude's words when the account has nothing left to spend. */
export const noCredit = (e: unknown) => e instanceof Anthropic.APIError && /credit balance/i.test(e.message)

/** The only door to Claude, so that no call goes uncounted. */
export async function callClaude(
  userId: string, options: { maxRetries: number; timeout: number }, params: Anthropic.MessageCreateParamsNonStreaming
): Promise<Anthropic.Message> {
  try {
    const res = await new Anthropic(options).messages.create(params)
    await recordSpend(userId, res.model, res.usage)
    return res
  } catch (e) {
    if (noCredit(e)) await creditRefused(userId)
    throw e
  }
}
