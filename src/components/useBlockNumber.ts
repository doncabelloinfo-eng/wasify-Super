'use client'

import { useAsk, useToast } from '@/components/ui'
import { formatPhone } from '@/lib/phone'

/** Asks, blocks or unblocks, and says how it went. True when it is done. */
export function useBlockNumber() {
  const ask = useAsk()
  const toast = useToast()
  return async (phone: string, on: boolean, name?: string | null): Promise<boolean> => {
    const who = name ? `${name} (${formatPhone(phone)})` : formatPhone(phone)
    const sure = await ask(on
      ? { title: 'Block this number?', body: `Nothing that ${who} writes or says gets in any more: no chat, no alert, no AI and no voice credit used. Scheduled messages to them are cancelled. You can unblock them at any time.`, yes: 'Block', danger: true }
      : { title: 'Unblock this number?', body: `${who} can write to you again. What they sent while they were blocked is not kept.`, yes: 'Unblock' })
    if (sure === null) return false
    try {
      const res = await fetch('/api/block', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, on }) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      toast(on ? 'Number blocked' : 'Number unblocked')
      return true
    } catch (e: any) {
      toast(e.message || 'That did not work. Try again.', 'red')
      return false
    }
  }
}
