import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { validDevice, vapidKeys } from '@/lib/push'
import { createServiceClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_DEVICES = 10

/** The key a browser needs to sign up, and the devices already signed up. */
export async function GET() {
  return withAuth(async ({ supabase }) => {
    const { publicKey } = await vapidKeys(createServiceClient())
    const { data } = await supabase.from('push_devices').select('id, label, created_at').order('created_at', { ascending: false })
    return { public_key: publicKey, devices: data ?? [] }
  })
}

export async function POST(request: Request) {
  return withAuth(async ({ userId }) => {
    const body = await jsonBody<{ subscription?: unknown; label?: string }>(request)
    const device = validDevice(body.subscription)
    if (!device) badRequest('This browser cannot receive alerts')

    // Service role: the same phone may have belonged to another login before,
    // and that login must stop getting alerts on it.
    const db = createServiceClient()
    await db.from('push_devices').delete().eq('endpoint', device.endpoint).neq('user_id', userId)
    const { error } = await db.from('push_devices').upsert(
      { user_id: userId, ...device, label: String(body.label ?? '').slice(0, 60) || null, seen_at: new Date().toISOString() },
      { onConflict: 'endpoint' }
    )
    if (error) throw new Error(error.message)

    const { data: all } = await db.from('push_devices').select('id').eq('user_id', userId).order('seen_at', { ascending: false })
    const extra = (all ?? []).slice(MAX_DEVICES).map((d: any) => d.id)
    if (extra.length) await db.from('push_devices').delete().in('id', extra)
    return { ok: true }
  })
}

export async function DELETE(request: Request) {
  return withAuth(async ({ supabase }) => {
    const { endpoint } = await jsonBody<{ endpoint?: string }>(request)
    if (!endpoint) badRequest('No device given')
    await supabase.from('push_devices').delete().eq('endpoint', endpoint)
    return { ok: true }
  })
}
