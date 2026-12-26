import { isSuppressed } from '@/lib/contacts'
import { leadForContact } from './leads'

/**
 * May an AI voice call this person?
 *
 * Nothing in Leadnest calls anybody yet. Whatever does one day asks here
 * first, right before dialling, and only `ok` is a yes. It reads the database
 * itself, so a screen left open or an old copy of a lead cannot say yes.
 */
export async function mayCallWithAi(db: any, userId: string, contactId: string): Promise<{ ok: true; phone: string } | { ok: false; reason: string }> {
  const no = (reason: string) => ({ ok: false as const, reason })

  const lead = await leadForContact(db, userId, contactId)
  if (!lead) return no('there is no lead for this contact')
  if (lead.call_consent !== true) return no('they did not agree to phone calls')
  if (lead.is_test) return no('test lead')
  if (lead.closed_at) return no('the lead is closed')

  const { data: contact } = await db.from('contacts').select('phone, opt_in_status, is_blocked').eq('id', contactId).eq('user_id', userId).maybeSingle()
  if (!contact?.phone) return no('there is no valid phone number')
  if (contact.opt_in_status === 'opted_out' || contact.is_blocked || (await isSuppressed(db, userId, contact.phone))) {
    return no('this person asked not to be contacted')
  }
  return { ok: true, phone: contact.phone }
}
