'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Sidebar, NAV_FOLDS, NAV_ITEMS, isActive, useFolds, type NavItem } from './Sidebar'
import { Topbar, type ShellNotification } from './Topbar'
import { APP_NAME } from '@/lib/brand'
import { listen, supabaseBrowser } from '@/lib/supabase/client'
import { IconBell, IconChevronDown, IconChevronRight, IconDashboard, IconMail, IconMenu, IconStore, IconWhatsApp } from '@/components/icons'
import { alertsOffQuietly, registerWorker } from '@/lib/push-client'
import { clearUnsent } from '@/lib/unsent'
import { countUnread, UNREAD_EVENT, UNREAD_ROWS, type Unread } from '@/lib/window'

export type ShellContext = {
  userName: string
  userEmail: string
  storeName: string | null
  storeDomain: string | null
  whatsappConnected: boolean
  qualityRating: string | null
  messagingTier: string | null
  unread: Unread
  notifications: ShellNotification[]
}

export function AppShell({ ctx, children }: { ctx: ShellContext; children: React.ReactNode }) {
  const pathname = usePathname()
  const [expanded, setExpanded] = useState(true)
  const [dark, setDark] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [counts, setCounts] = useState(ctx.unread)
  const unread = counts.whatsapp + counts.email
  const params = useSearchParams()
  const byEmail = pathname === '/inbox' && params.get('ch') === 'email'
  /** On a phone an open chat takes the whole screen. */
  const inChat = pathname === '/inbox' && !!params.get('c')
  const [notifs, setNotifs] = useState<ShellNotification[]>(ctx.notifications)
  const folds = useFolds(pathname)

  // Collapse the rail on narrow desktop, exactly like the prototype.
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1280px)')
    const apply = () => setExpanded(!mq.matches)
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  // Restore the theme before first paint of the app area.
  useEffect(() => {
    const saved = localStorage.getItem('wasify-theme')
    const prefers = window.matchMedia('(prefers-color-scheme: dark)').matches
    const isDark = saved ? saved === 'dark' : prefers
    setDark(isDark)
    document.documentElement.toggleAttribute('data-dark', isDark)
  }, [])

  const toggleDark = useCallback(() => {
    setDark((prev) => {
      const next = !prev
      document.documentElement.toggleAttribute('data-dark', next)
      localStorage.setItem('wasify-theme', next ? 'dark' : 'light')
      return next
    })
  }, [])

  useEffect(() => setMenuOpen(false), [pathname])
  useEffect(registerWorker, [])

  const markRead = useCallback((ids: string[]) => {
    const read_at = new Date().toISOString()
    setNotifs((prev) => prev.map((n) => (ids.includes(n.id) ? { ...n, read_at } : n)))
    supabaseBrowser().from('notifications').update({ read_at }).in('id', ids).then(({ error }) => error && console.error(error.message))
  }, [])

  // While the sheet is open: Escape closes it, and the page behind must not
  // scroll — otherwise a phone scrolls the content under the overlay.
  useEffect(() => {
    if (!menuOpen) return

    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    window.addEventListener('keydown', onKey)

    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [menuOpen])

  // Live unread badge + notification bell.
  useEffect(() => {
    const sb = supabaseBrowser()

    const refreshUnread = async () => {
      const { data } = await sb.from('conversations').select('unread_count, email_unread').or(UNREAD_ROWS)
      if (data) setCounts(countUnread(data))
    }

    const stop = listen('shell', (c) => c
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, refreshUnread)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, (payload) => {
        setNotifs((prev) => [payload.new as ShellNotification, ...prev].slice(0, 20))
      }))

    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshUnread()
    }
    const onInbox = (e: Event) => setCounts((e as CustomEvent<Unread>).detail)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(UNREAD_EVENT, onInbox)

    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(UNREAD_EVENT, onInbox)
    }
  }, [])

  const currentLabel = useMemo(() => NAV_ITEMS.find((n) => isActive(pathname, n.href))?.label ?? APP_NAME, [pathname])

  const sheetRow = ({ href, label, Icon }: NavItem) => {
    const active = isActive(pathname, href)
    return (
      <Link
        key={href}
        href={href}
        onClick={() => setMenuOpen(false)}
        aria-current={active ? 'page' : undefined}
        className="flex min-h-12 items-center gap-3 rounded-[10px] px-3 py-2.5 text-[15px] no-underline active:opacity-70"
        style={{ background: active ? 'var(--w-greentint)' : 'transparent', color: active ? 'var(--w-green-text)' : 'var(--w-text)', fontWeight: active ? 700 : 500 }}
      >
        <span className="flex w-[22px] min-w-[22px]" style={{ color: active ? 'var(--w-green-text)' : 'var(--w-muted)' }}><Icon size={22} /></span>
        <span className="flex-1">{label}</span>
      </Link>
    )
  }

  return (
    <div
      className="w-app-root flex h-screen w-full overflow-hidden"
      data-chat={inChat || undefined}
      style={{ background: 'var(--w-canvas)' }}
    >
      <Sidebar expanded={expanded} onToggle={() => setExpanded((v) => !v)} unread={unread} />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          storeName={ctx.storeName}
          storeDomain={ctx.storeDomain}
          connected={ctx.whatsappConnected}
          qualityRating={ctx.qualityRating}
          messagingTier={ctx.messagingTier}
          userName={ctx.userName}
          userEmail={ctx.userEmail}
          notifications={notifs}
          onRead={markRead}
          dark={dark}
          onToggleDark={toggleDark}
          onOpenMobileNav={() => setMenuOpen((v) => !v)}
          currentLabel={currentLabel}
        />

        {menuOpen && (
          <>
            <div
              onClick={() => setMenuOpen(false)}
              className="fixed inset-x-0 bottom-0 top-14 z-[70]"
              style={{ background: 'rgba(15,23,42,.45)' }}
            />
            <div
              role="dialog"
              aria-label="Screens"
              className="w-sheet w-safe-bottom fixed left-2 right-2 top-[60px] z-[75] max-h-[calc(100dvh-76px)] overflow-y-auto rounded-2xl border p-2"
              style={{
                background: 'var(--w-card)',
                borderColor: 'var(--w-border)',
                boxShadow: '0 16px 40px rgba(16,24,40,.28)',
              }}
            >
              {[...NAV_ITEMS.filter((n) => n.group === 'main' && !n.tab), ...NAV_ITEMS.filter((n) => n.group === 'end').reverse()].map(sheetRow)}
              {sheetRow({ href: '/settings?s=phone', label: 'Phone app and alerts', Icon: IconBell, group: 'end' })}

              {/* Theme + sign-out live in the topbar on desktop, but those
                  buttons are cramped on a phone — surface them here too. */}
              <div className="mt-1.5 flex gap-2 px-1 pt-2" style={{ borderTop: '1px solid var(--w-border)' }}>
                <button
                  onClick={toggleDark}
                  className="flex-1 cursor-pointer rounded-[10px] border px-3 py-2.5 text-[13.5px] font-medium"
                  style={{ borderColor: 'var(--w-border)', background: 'transparent', color: 'var(--w-text)' }}
                >
                  {dark ? 'Light mode' : 'Dark mode'}
                </button>
                <button
                  onClick={async () => {
                    clearUnsent()
                    await alertsOffQuietly()
                    await supabaseBrowser().auth.signOut()
                    window.location.href = '/login'
                  }}
                  className="flex-1 cursor-pointer rounded-[10px] border px-3 py-2.5 text-[13.5px] font-medium"
                  style={{ borderColor: 'var(--w-border)', background: 'transparent', color: 'var(--w-error-text)' }}
                >
                  Sign out
                </button>
              </div>

              {NAV_FOLDS.map(([g, label]) => {
                const open = folds.open.includes(g)
                return (
                  <div key={g}>
                    <button onClick={() => folds.toggle(g)} aria-expanded={open} className="flex min-h-12 w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-3 text-left text-[14px] font-semibold" style={{ color: 'var(--w-muted)' }}>
                      <span className="flex-1">{label}</span>
                      {open ? <IconChevronDown size={18} /> : <IconChevronRight size={18} />}
                    </button>
                    {open && NAV_ITEMS.filter((n) => n.group === g).map(sheetRow)}
                  </div>
                )
              })}

              <div
                className="px-3 pb-1 pt-3 text-[11.5px] leading-relaxed"
                style={{ color: 'var(--w-muted)' }}
              >
                <span className="flex items-center gap-[7px] font-semibold" style={{ color: ctx.whatsappConnected ? 'var(--w-green-text)' : 'var(--w-error-text)' }}>
                  <span
                    className="h-[7px] w-[7px] rounded-full"
                    style={{ background: ctx.whatsappConnected ? '#22C55E' : '#EF4444' }}
                  />
                  {ctx.whatsappConnected
                    ? `Connected · Quality ${ctx.qualityRating || '—'} · Tier ${ctx.messagingTier || '—'}`
                    : 'WhatsApp not connected'}
                </span>
                <span className="mt-1 block">
                  Store: <b style={{ color: 'var(--w-text)' }}>{ctx.storeName || ctx.storeDomain || 'not connected'}</b>
                </span>
              </div>
            </div>
          </>
        )}

        <div id="w-screen-area" className="flex min-h-0 min-w-0 flex-1">
          {children}
        </div>

        <nav className="w-tabbar" aria-label="Main">
          {[
            { href: '/dashboard', label: 'Home', Icon: IconDashboard, on: pathname === '/dashboard', count: 0 },
            { href: '/inbox', label: 'WhatsApp', Icon: IconWhatsApp, on: pathname === '/inbox' && !byEmail, count: counts.whatsapp },
            { href: '/inbox?ch=email', label: 'Email', Icon: IconMail, on: byEmail, count: counts.email },
            { href: '/leads', label: 'Leads', Icon: IconStore, on: pathname === '/leads', count: 0 },
          ].map(({ href, label, Icon, on, count }) => (
            <Link key={href} href={href} aria-current={on ? 'page' : undefined} style={{ color: on ? 'var(--w-green-text)' : 'var(--w-muted)' }}>
              <span className="relative">
                <Icon size={22} />
                {count > 0 && <span className="w-tabcount">{count > 99 ? '99+' : count}</span>}
              </span>
              {label}
            </Link>
          ))}
          <button onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen} style={{ color: menuOpen ? 'var(--w-green-text)' : 'var(--w-muted)' }}>
            <IconMenu size={22} />
            More
          </button>
        </nav>
      </div>
    </div>
  )
}
