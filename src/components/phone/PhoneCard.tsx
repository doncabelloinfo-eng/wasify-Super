'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { APP_NAME } from '@/lib/brand'
import { alertState } from '@/lib/push-client'

const HIDDEN = 'wasify-phone-card'

/** On the phone dashboard until alerts are on or it is closed. */
export function PhoneCard() {
  const [show, setShow] = useState(false)
  useEffect(() => {
    if (!localStorage.getItem(HIDDEN)) alertState().then((s) => setShow(s === 'off'))
  }, [])
  if (!show) return null
  return (
    <div data-r="mobileonly" className="mb-4 items-center gap-3 rounded-xl border px-3.5 py-3" style={{ background: 'var(--w-greentint)', borderColor: '#BBF7D0' }}>
      <div className="min-w-0 flex-1 text-[13px]">
        <b>{APP_NAME} on this phone</b>
        <div style={{ color: 'var(--w-muted)' }}>Install it and get an alert for every message.</div>
      </div>
      <Link href="/settings?s=phone" className="whitespace-nowrap text-[13px] font-semibold">Set up ›</Link>
      <button
        aria-label="Close"
        onClick={() => {
          localStorage.setItem(HIDDEN, '1')
          setShow(false)
        }}
        className="cursor-pointer border-0 bg-transparent px-2 text-[16px]"
        style={{ color: 'var(--w-muted)' }}
      >
        ×
      </button>
    </div>
  )
}
