import { withAuth, badRequest } from '@/lib/api'
import { APP_NAME } from '@/lib/brand'
import { sendPush } from '@/lib/push'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST() {
  return withAuth(async ({ userId }) => {
    const sent = await sendPush(userId, { title: APP_NAME, body: 'Alerts work on this phone.', link: '/dashboard', loud: true })
    if (!sent) badRequest('The alert could not be delivered. Turn alerts off and on again.')
    return { sent }
  })
}
