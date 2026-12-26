import crypto from 'crypto'

/** Resend over plain HTTP: four calls do not need another dependency. */

const BASE = 'https://api.resend.com'

export type ResendResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; error: string }

async function call<T>(key: string, path: string, init: RequestInit = {}): Promise<ResendResult<T>> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    })
  } catch (e: any) {
    return { ok: false, status: 0, code: 'network', error: `Resend did not answer: ${e?.message ?? e}` }
  }
  const json: any = await res.json().catch(() => null)
  if (res.ok) return { ok: true, data: json as T }
  const code = String(json?.name ?? json?.error?.name ?? res.status)
  return { ok: false, status: res.status, code, error: explain(res.status, code, json?.message ?? json?.error?.message) }
}

function explain(status: number, code: string, message?: string): string {
  if (code === 'daily_quota_exceeded') return 'The daily email limit of the Resend plan is used up'
  if (code === 'monthly_quota_exceeded') return 'The monthly email limit of the Resend plan is used up'
  if (code === 'restricted_api_key') return 'This Resend key can only send. Create one with full access, so answers can be read too'
  if (status === 401 || code === 'invalid_api_key') return 'Resend does not accept this API key'
  return message || `Resend answered with error ${status}`
}

export type OutgoingEmail = {
  from: string
  to: string
  subject: string
  text: string
  html: string
  headers?: Record<string, string>
  attachments?: Array<{ filename: string; content: string }>
}

export const sendViaResend = (key: string, email: OutgoingEmail, idempotencyKey: string) =>
  call<{ id: string }>(key, '/emails', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ ...email, to: [email.to] }),
  })

export type ReceivedEmail = {
  html: string | null
  text: string | null
  headers: Record<string, string> | null
}
export type ReceivedFile = {
  id: string
  filename: string | null
  content_type: string | null
  content_disposition: string | null
  size?: number
  download_url: string
}

export const fetchReceived = (key: string, id: string) => call<ReceivedEmail>(key, `/emails/receiving/${encodeURIComponent(id)}`)
export const fetchReceivedFiles = (key: string, id: string) =>
  call<{ data: ReceivedFile[] }>(key, `/emails/receiving/${encodeURIComponent(id)}/attachments`)

export type ResendDomain = { id: string; name: string; status: string; capabilities?: { sending?: string; receiving?: string } }
export const listDomains = (key: string) => call<{ data: ResendDomain[] }>(key, '/domains')

/**
 * Resend signs its webhooks the Svix way: HMAC over "id.timestamp.body" with
 * the base64 secret that follows "whsec_". Old timestamps are refused so a
 * captured request cannot be replayed.
 */
export function validSignature(secret: string, headers: Headers, raw: string, now = Date.now()): boolean {
  const id = headers.get('svix-id')
  const timestamp = headers.get('svix-timestamp')
  const given = headers.get('svix-signature')
  if (!id || !timestamp || !given) return false
  if (!(Math.abs(now / 1000 - Number(timestamp)) <= 300)) return false

  const key = Buffer.from(secret.trim().replace(/^whsec_/, ''), 'base64')
  if (!key.length) return false
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${raw}`).digest()
  return given.split(' ').some((part) => {
    const [version, value] = part.split(',')
    const signature = Buffer.from(value ?? '', 'base64')
    return version === 'v1' && signature.length === expected.length && crypto.timingSafeEqual(signature, expected)
  })
}
