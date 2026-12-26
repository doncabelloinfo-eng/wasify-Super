import { generateRequestDetails, generateVAPIDKeys } from 'web-push'
import { decrypt, encrypt } from '@/lib/crypto'
import { siteUrl } from '@/lib/site-url'
import { createServiceClient } from '@/lib/supabase/server'

/**
 * Alerts on the phone, through the browser's own push service. The text is
 * encrypted for the one device it goes to; Google and Apple only pass it on.
 */

export type Alert = {
  title: string
  body: string
  /** Page inside the app that opens on tap. */
  link: string
  /** Rings again when it replaces an older alert about the same thing. */
  loud?: boolean
}

/** Where browsers may ask us to send. Anything else is somebody probing our server. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/]

export function validDevice(sub: any): { endpoint: string; p256dh: string; auth: string } | null {
  const { endpoint, keys } = sub ?? {}
  const bytes = (v: unknown) => (typeof v === 'string' && /^[\w-]+=*$/.test(v) ? Buffer.from(v, 'base64url').length : 0)
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || bytes(keys?.p256dh) !== 65 || bytes(keys?.auth) !== 16) return null
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'https:' || url.port || url.username || !PUSH_HOSTS.some((h) => h.test(url.hostname))) return null
  } catch {
    return null
  }
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth }
}

/** Made once, on first use, so there is no extra key to set up in Vercel. */
export async function vapidKeys(db: any): Promise<{ publicKey: string; privateKey: string }> {
  const read = async () => {
    const { data, error } = await db.from('app_secrets').select('value').eq('name', 'vapid').maybeSingle()
    if (error) throw new Error(`push keys: ${error.message}`)
    return data ? JSON.parse(decrypt(data.value)) : null
  }
  const have = await read()
  if (have) return have
  // Two requests can get here together: the first one saved wins.
  await db.from('app_secrets').upsert(
    { name: 'vapid', value: encrypt(JSON.stringify(generateVAPIDKeys())) },
    { onConflict: 'name', ignoreDuplicates: true }
  )
  const made = await read()
  if (!made) throw new Error('push keys could not be saved')
  return made
}

const cut = (v: string, max: number) => {
  const one = v.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** One alert per chat or lead: a newer one takes the older one's place. */
export const alertPayload = (a: Alert) => ({ title: cut(a.title, 60), body: cut(a.body, 180), link: a.link, tag: a.link, loud: !!a.loud })

/** Returns how many devices took it. Never throws: an alert must not break what raised it. */
export async function sendPush(userId: string, alert: Alert): Promise<number> {
  try {
    const db = createServiceClient()
    const { data: devices } = await db.from('push_devices').select('id, endpoint, p256dh, auth').eq('user_id', userId)
    if (!devices?.length) return 0
    const keys = await vapidKeys(db)
    const site = siteUrl()
    const vapidDetails = { subject: site?.startsWith('https:') ? site : 'mailto:alerts@example.com', ...keys }

    const results = await Promise.all(devices.map(async (d: any) => {
      try {
        const req = generateRequestDetails(
          { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
          JSON.stringify(alertPayload(alert)),
          { vapidDetails, TTL: 86_400, urgency: 'high' }
        )
        const res = await fetch(req.endpoint, {
          method: 'POST', headers: req.headers as Record<string, string>, body: new Uint8Array(req.body as Buffer), signal: AbortSignal.timeout(6000),
        })
        // The app was removed from that phone, or alerts were switched off there.
        if (res.status === 404 || res.status === 410) await db.from('push_devices').delete().eq('id', d.id)
        else if (!res.ok) console.error('[push]', res.status, (await res.text()).slice(0, 200))
        return res.ok
      } catch (e) {
        console.error('[push] not sent', e)
        return false
      }
    }))
    return results.filter(Boolean).length
  } catch (e) {
    console.error('[push]', e)
    return 0
  }
}
