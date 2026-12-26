import { withAuth, jsonBody, badRequest, type Ctx } from '@/lib/api'
import { MEDIA_BUCKET } from '@/lib/whatsapp/media-ref'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Wipe the tenant's MESSAGING data — for starting over with a new WhatsApp
 * number.
 *
 * Deliberately narrow. Deleted: contacts (and everything hanging off them),
 * conversations + messages, tags, templates, broadcasts with their reports,
 * import history, B2B leads with their cards, COD confirmations, recovery tracking, webhook event log,
 * and the photos, voice notes and documents customers sent.
 * KEPT: Shopify data (orders/products/checkouts — the store didn't change),
 * flow/automation/chatbot definitions, segment definitions, custom-field
 * definitions, credentials and settings, and BOTH SUPPRESSION LISTS (phone and
 * email) — people who said STOP stay suppressed across the number change; consent does not
 * reset with the SIM.
 *
 * Runs on the RLS client, so even a bug here cannot reach another tenant.
 * The typed confirmation is enforced server-side on top of the UI's checks.
 */
const WIPE_ORDER = [
  // Children before parents — most cascade anyway, but explicit order makes
  // a partial failure land in a sane, resumable state.
  'ai_replies',
  'b2b_orders',
  'b2b_leads',
  'messages',
  'conversations',
  'broadcast_recipients',
  'broadcasts',
  'contact_imports',
  'cod_confirmations',
  'checkout_recoveries',
  'contact_tags',
  'tags',
  'contacts',
  'message_templates',
  'whatsapp_webhook_events',
] as const

export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ confirm?: string }>(request)
    if ((body.confirm ?? '').trim().toUpperCase() !== 'DELETE') {
      badRequest('Type DELETE to confirm — nothing was removed')
    }

    const removed: Record<string, number> = {}

    // Files first: once the messages are gone nothing points at them, and a
    // customer's photo would sit in storage with no way to find it.
    removed.files = await removeStoredFiles(supabase, userId)

    // Cards on the board that only existed because of a lead.
    const { data: cards } = await supabase.from('b2b_leads').select('deal_id').eq('user_id', userId).not('deal_id', 'is', null)
    for (let i = 0; i < (cards?.length ?? 0); i += 100) {
      await supabase.from('deals').delete().in('id', cards!.slice(i, i + 100).map((c) => c.deal_id))
    }

    for (const table of WIPE_ORDER) {
      const { count, error } = await supabase
        .from(table)
        .delete({ count: 'exact' })
        .eq('user_id', userId)
      if (error) {
        badRequest(`Stopped at "${table}": ${error.message} — tables after it were not touched. Fix and run again; the wipe is resumable.`)
      }
      removed[table] = count ?? 0
    }

    // Segment definitions survive, but their cached member counts would lie.
    await supabase.from('segments').update({ member_count: 0 }).eq('user_id', userId)

    return { ok: true, removed }
  })
}

async function removeStoredFiles(supabase: Ctx['supabase'], userId: string): Promise<number> {
  const bucket = supabase.storage.from(MEDIA_BUCKET)
  let total = 0

  for (;;) {
    const { data: files, error } = await bucket.list(userId, { limit: 1000 })
    if (error) badRequest(`Stopped at stored files: ${error.message} — nothing else was touched.`)
    if (!files?.length) return total

    const { data: gone, error: removeError } = await bucket.remove(files.map((f) => `${userId}/${f.name}`))
    // An empty result means the delete was refused; looping again would never end.
    if (removeError || !gone?.length) {
      badRequest(`Stopped at stored files: ${removeError?.message ?? 'delete was refused'} — nothing else was touched.`)
    }
    total += gone.length
  }
}
