import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { suppressEmail, validUnsubscribe } from '@/lib/email/store'
import { cancelEmailJobs } from '@/lib/b2b/jobs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Leaves our emails, and only our emails: WhatsApp has its own STOP.
 *
 * Opening the link changes nothing — mail scanners open every link they see.
 * The button on the page, or the mail program's own one-click, does.
 */
async function find(request: Request) {
  const url = new URL(request.url)
  const id = url.searchParams.get('c') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id) || !validUnsubscribe(id, url.searchParams.get('s') ?? '')) return null
  const db = createServiceClient()
  const { data } = await db.from('contacts').select('id, user_id, email').eq('id', id).maybeSingle()
  return data?.email ? { db, contact: data } : null
}

export async function GET(request: Request) {
  if (!(await find(request))) return page('Este enlace ya no es válido.', 404)
  return page('¿Quieres dejar de recibir nuestros emails?', 200, '<form method="post"><button>No quiero recibir más emails</button></form>')
}

export async function POST(request: Request) {
  const found = await find(request)
  if (!found) return page('Este enlace ya no es válido.', 404)
  const { db, contact } = found
  await suppressEmail(db, contact.user_id, contact.email, 'unsubscribe')
  await cancelEmailJobs(db, contact.user_id, contact.id, 'unsubscribed from our emails')
  await db.from('consent_events').insert({
    user_id: contact.user_id, contact_id: contact.id, event: 'opt_out', source: 'email unsubscribe', detail: 'Used the unsubscribe link in an email',
  })
  return page('Listo. No recibirás más emails nuestros.', 200)
}

function page(text: string, status: number, extra = '') {
  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Don Cabello</title><style>body{font:16px/1.5 Arial,sans-serif;color:#111827;display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;text-align:center}button{font:inherit;font-weight:700;padding:12px 20px;border:0;border-radius:10px;background:#111827;color:#fff;cursor:pointer}</style><main><p>${text}</p>${extra}</main></html>`
  return new NextResponse(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}
