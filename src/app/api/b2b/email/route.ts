import { withAuth, badRequest } from '@/lib/api'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import { listDomains } from '@/lib/email/resend'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Is the domain of our address ready to send, and to receive answers? */
export async function POST() {
  return withAuth(async ({ supabase, userId }) => {
    const config = await getB2bConfig(supabase, userId)
    const key = secretOf(config.email_api_key)
    if (!key || !config.email_address) badRequest('Save the address and the Resend key first')

    const res = await listDomains(key!)
    if (!res.ok) badRequest(res.error)
    const name = config.email_address!.split('@')[1]
    const domain = res.data.data?.find((d) => d.name.toLowerCase() === name)
    if (!domain) badRequest(`${name} is not in this Resend account yet. Add it there under Domains`)

    const verified = domain!.status === 'verified'
    return {
      domain: name,
      verified,
      status: domain!.status.replace(/_/g, ' '),
      receiving: domain!.capabilities?.receiving === 'enabled',
      has_secret: !!config.email_webhook_secret,
    }
  })
}
