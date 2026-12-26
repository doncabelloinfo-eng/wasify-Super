import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { isRegistered } from '@/lib/meta/choose'
import { fetchPhoneNumberInfo, getWhatsAppConfig, registerPhoneNumber } from '@/lib/whatsapp/graph'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Register the chosen number at the Cloud API. Only ever from the button, with
 * the number typed back: it ends the connection of any other software. The PIN
 * goes to Meta and is neither saved nor logged.
 */
export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    const body = await jsonBody(request)
    const config = await getWhatsAppConfig(userId)
    if (!config) return badRequest('Choose the number first')
    if (!/^\d{6}$/.test(String(body.pin ?? ''))) badRequest('The PIN has 6 digits')

    const now = await fetchPhoneNumberInfo(config.phone_number_id, config.token)
    if (!now.ok) return badRequest(now.error.message)
    if (isRegistered(now.data)) badRequest('This number is already registered. Nothing was changed.')
    const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')
    if (digits(body.confirm) !== digits(now.data.display_phone_number)) badRequest(`To confirm, type the number exactly: ${now.data.display_phone_number}`)

    const res = await registerPhoneNumber(config.phone_number_id, config.token, String(body.pin))
    if (!res.ok) return badRequest(`Meta did not register the number: ${res.error.message}. It allows 10 tries in 72 hours.`)
    return { ok: true, number: now.data.display_phone_number }
  })
}
