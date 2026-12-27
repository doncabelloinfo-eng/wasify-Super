import { blockedRow } from '@/lib/contacts'
import { getWhatsAppConfig, graphFetch } from '@/lib/whatsapp/graph'
import { phonesMatch, sanitizePhone } from '@/lib/phone'
import { stopLead, stopRun } from '@/lib/workflows/engine'

/**
 * Numbers nobody wants to hear from. What a blocked number writes is dropped
 * before anything reads it: no chat, no alert, no voice text, no AI. That is
 * our own gate and it always works. Meta is asked to stop them as well, but it
 * only takes people who wrote in the last 24 hours, so it is an extra.
 */

const WHY = 'their number is blocked'
/** How often a message that got through makes us ask Meta once more. */
const ASK_META = 3

/** True when Meta did it, else why not. */
async function atMeta(userId: string, phone: string, on: boolean): Promise<true | string> {
  const config = await getWhatsAppConfig(userId)
  if (!config) return 'WhatsApp is not connected'
  const res = await graphFetch<any>(`${config.phone_number_id}/block_users`, config.token, {
    method: on ? 'POST' : 'DELETE',
    body: JSON.stringify({ messaging_product: 'whatsapp', block_users: [{ user: phone }] }),
  })
  if (!res.ok) return res.error.message
  const done = res.data?.block_users?.[on ? 'added_users' : 'removed_users'] ?? []
  return done.length > 0 || (res.data?.block_users?.failed_users?.[0]?.errors?.[0]?.message ?? 'Meta did not say that it worked')
}

const contactsWith = async (db: any, userId: string, phone: string): Promise<Array<{ id: string }>> => {
  const { data } = await db.from('contacts').select('id, phone').eq('user_id', userId).like('phone', `%${phone.slice(-8)}`).limit(50)
  return (data ?? []).filter((c: any) => phonesMatch(c.phone, phone))
}

export async function blockNumber(db: any, userId: string, input: string): Promise<{ meta: boolean }> {
  const phone = sanitizePhone(input)
  const contacts = await contactsWith(db, userId, phone)
  const ids = contacts.map((c) => c.id)

  // Our own gate first: from here on nothing of theirs is read.
  const { data: rows } = await db.from('suppression_list').select('id, phone, blocked_at').eq('user_id', userId).like('phone', `%${phone.slice(-8)}`).limit(20)
  const known = (rows ?? []).find((r: any) => phonesMatch(r.phone, phone))
  const blocked = { blocked_at: known?.blocked_at ?? new Date().toISOString() }
  const { error } = known
    ? await db.from('suppression_list').update(blocked).eq('id', known.id)
    : await db.from('suppression_list').insert({ user_id: userId, phone, contact_id: ids[0] ?? null, reason: 'blocked', source: 'manual', ...blocked })
  if (error) throw new Error(`block: ${error.message}`)

  if (ids.length) {
    const now = new Date().toISOString()
    const { error: flag } = await db.from('contacts').update({ is_blocked: true }).in('id', ids)
    if (flag) throw new Error(`block: ${flag.message}`)
    const { data: chats } = await db.from('conversations').update({ status: 'closed', unread_count: 0, snoozed_until: null }).in('contact_id', ids).select('id')
    const { data: runs } = await db.from('flow_runs').select('*').in('contact_id', ids).eq('status', 'active')
    for (const run of runs ?? []) await stopRun(db, run, WHY)
    const { data: leads } = await db.from('b2b_leads').select('id').in('contact_id', ids)
    for (const lead of leads ?? []) await stopLead(db, lead.id, WHY)
    await db.from('ai_replies').update({ status: 'discarded', decided_at: now }).in('contact_id', ids).eq('status', 'draft')
    if (chats?.length) await db.from('chatbot_handoffs').update({ resolved_at: now }).in('conversation_id', chats.map((c: any) => c.id)).is('resolved_at', null)
    await db.from('automation_pending').delete().in('contact_id', ids)
  }

  const meta = await atMeta(userId, phone, true)
  if (meta === true) await db.from('suppression_list').update({ blocked_by_meta: true }).eq('user_id', userId).eq('phone', known?.phone ?? phone)
  else console.warn('[block] not blocked at Meta', meta)
  return { meta: meta === true }
}

export async function unblockNumber(db: any, userId: string, input: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const phone = sanitizePhone(input)
  const row = await blockedRow(db, userId, phone)
  if (row?.blocked_by_meta) {
    // Ours stays shut until theirs is open, or nobody would see why nothing arrives.
    const meta = await atMeta(userId, phone, false)
    if (meta !== true) return { ok: false, error: `WhatsApp did not unblock the number: ${meta}. Try again in a moment.` }
  }
  if (row) {
    // Someone who had said stop before is still on that list.
    const { error } = row.reason === 'blocked'
      ? await db.from('suppression_list').delete().eq('id', row.id)
      : await db.from('suppression_list').update({ blocked_at: null, blocked_by_meta: false, blocked_count: 0 }).eq('id', row.id)
    if (error) throw new Error(`unblock: ${error.message}`)
  }
  const ids = (await contactsWith(db, userId, phone)).map((c) => c.id)
  if (ids.length) await db.from('contacts').update({ is_blocked: false }).in('id', ids)
  return { ok: true }
}

/** A blocked number wrote again. Counted, and nothing else is looked at. */
export async function keptOut(db: any, userId: string, row: any, phone: string) {
  const count = (row.blocked_count ?? 0) + 1
  // They wrote just now, which is the moment Meta accepts a block.
  const meta = !row.blocked_by_meta && count <= ASK_META && (await atMeta(userId, phone, true)) === true
  await db.from('suppression_list').update({ blocked_count: count, ...(meta ? { blocked_by_meta: true } : {}) }).eq('id', row.id)
}
