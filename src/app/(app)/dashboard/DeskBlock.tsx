'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import type { Desk } from '@/app/api/dashboard/desk/route'
import { Card, CardTitle, ErrorState, Skeleton, money, num, relTime } from '@/components/ui'
import { supabaseBrowser } from '@/lib/supabase/client'

const SHOWN = 6

/** First thing on the dashboard: what waits for a person, then how the B2B leads stand. */
export function DeskBlock() {
  const [desk, setDesk] = useState<Desk | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard/desk', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setDesk(json)
      setError('')
    } catch (e: any) {
      setError(e.message || 'Could not load')
    }
  }, [])

  useEffect(() => {
    load()
    const sb = supabaseBrowser()
    const live = sb.channel('desk').on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, load).subscribe()
    const onVisible = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(onVisible, 60_000)
    return () => {
      sb.removeChannel(live)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
    }
  }, [load])

  if (error && !desk) return <div className="mb-5"><ErrorState error={error} onRetry={load} /></div>

  const tiles = desk && [
    { label: 'WhatsApp unread', value: num(desk.unread.whatsapp), href: '/inbox', hot: desk.unread.whatsapp > 0 },
    { label: 'Email unread', value: num(desk.unread.email), href: '/inbox?ch=email', hot: desk.unread.email > 0 },
    { label: 'New leads, 7 days', value: num(desk.leads.fresh), href: '/leads' },
    { label: 'B2B sales this month', value: money(desk.sales.month), href: '/leads' },
  ]
  const stages = desk?.leads.stages.filter((s) => s.count > 0) ?? []
  const most = Math.max(1, ...stages.map((s) => s.count))

  return (
    <div className="mb-5">
      <div className="w-tiles mb-3.5 grid grid-cols-4 gap-3.5">
        {(tiles ?? Array.from({ length: 4 })).map((t: any, i) => (
          <Card key={i} padding={0}>
            {t ? (
              <Link href={t.href} className="block px-[18px] py-4 no-underline" style={{ color: 'var(--w-text)' }}>
                <div className="text-[12.5px] font-medium leading-snug" style={{ color: 'var(--w-muted)' }}>{t.label}</div>
                <div className="mt-1 text-[24px] font-bold tracking-[-0.02em]" style={{ color: t.hot ? 'var(--w-green-text)' : undefined }}>{t.value}</div>
              </Link>
            ) : (
              <div className="px-[18px] py-4"><Skeleton h={12} w="60%" /><div className="mt-2"><Skeleton h={22} w="40%" /></div></div>
            )}
          </Card>
        ))}
      </div>

      <div data-r="grid" className="grid gap-3.5" style={{ gridTemplateColumns: '1.35fr 1fr' }}>
        <Card>
          <CardTitle title="Needs you" sub="Drafts to approve, chats handed over, businesses to verify" />
          {!desk ? <Skeleton h={90} /> : desk.waiting.length === 0 ? (
            <div className="py-3 text-[13px]" style={{ color: 'var(--w-muted)' }}>Nothing is waiting for you.</div>
          ) : (
            <>
              {desk.waiting.slice(0, all ? undefined : SHOWN).map((w) => (
                <Link key={w.id} href={w.link} className="flex min-h-11 items-center gap-3 py-2 no-underline" style={{ borderTop: '1px solid var(--w-border)', color: 'var(--w-text)' }}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-semibold">{w.who}</span>
                    <span className="line-clamp-2 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>{w.why}</span>
                  </span>
                  <span className="shrink-0 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>{relTime(w.at)}</span>
                </Link>
              ))}
              {!all && desk.waiting.length > SHOWN && (
                <button onClick={() => setAll(true)} className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-semibold" style={{ color: 'var(--w-green-text)' }}>
                  Show all {desk.waiting.length}
                </button>
              )}
            </>
          )}
        </Card>

        <Card>
          <CardTitle title="B2B leads" sub={desk ? `${num(desk.leads.open)} in progress · ${money(desk.sales.total)} from ${num(desk.sales.orders)} paid orders` : undefined} />
          {!desk ? <Skeleton h={90} /> : stages.length === 0 ? (
            <div className="py-3 text-[13px]" style={{ color: 'var(--w-muted)' }}>No leads yet. They arrive here from the Meta form.</div>
          ) : (
            stages.map((s) => (
              <div key={s.key} className="flex items-center gap-3 py-1.5 text-[12.5px]">
                <span className="w-32 shrink-0 truncate">{s.name}</span>
                <span className="h-2 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--w-canvas)' }}>
                  <span className="block h-full rounded-full" style={{ width: `${(s.count / most) * 100}%`, background: 'var(--w-btn)' }} />
                </span>
                <b className="w-7 text-right">{num(s.count)}</b>
              </div>
            ))
          )}
        </Card>
      </div>
    </div>
  )
}
