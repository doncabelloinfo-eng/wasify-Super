import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { blockNumber, unblockNumber } from '@/lib/block'
import { sanitizePhone, isValidPhone } from '@/lib/phone'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Block a number, or let it write again. */
export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    const { phone, on } = await jsonBody<{ phone: string; on: boolean }>(request)
    const digits = sanitizePhone(phone)
    if (!isValidPhone(digits)) badRequest('Enter a valid number with its country code')
    if (typeof on !== 'boolean') badRequest('Say whether to block or unblock')
    const db = createServiceClient()
    if (on) return { ok: true, ...(await blockNumber(db, userId, digits)) }
    const res = await unblockNumber(db, userId, digits)
    if (!res.ok) badRequest(res.error)
    return { ok: true }
  })
}
