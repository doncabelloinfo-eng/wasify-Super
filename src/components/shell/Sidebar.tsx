'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { APP_NAME } from '@/lib/brand'
import {
  IconAnalytics, IconBroadcasts, IconBell, IconCarts, IconCatalog, IconChatbot, IconChevronLeft, IconChevronRight,
  IconClock, IconContacts, IconDashboard, IconFlows, IconInbox, IconIntegrations, IconPipelines, IconPopup,
  IconChevronDown, IconSegments, IconSettings, IconStore, IconTemplates, IconWhatsApp,
} from '@/components/icons'

export type NavGroup = 'main' | 'more' | 'shop' | 'end'
export type NavItem = { href: string; label: string; Icon: typeof IconDashboard; group: NavGroup; badgeKey?: 'unread'; tab?: boolean }
/** Folded away until somebody needs them. */
export const NAV_FOLDS: Array<[NavGroup, string]> = [['more', 'More tools'], ['shop', 'Shop tools']]

export const NAV_ITEMS: NavItem[] = [
  // tab: has its own place in the bar at the bottom of the phone.
  { href: '/dashboard', label: 'Dashboard', Icon: IconDashboard, group: 'main', tab: true },
  { href: '/inbox', label: 'Inbox', Icon: IconInbox, group: 'main', badgeKey: 'unread', tab: true },
  { href: '/leads', label: 'B2B leads', Icon: IconStore, group: 'main', tab: true },
  { href: '/contacts', label: 'Contacts', Icon: IconContacts, group: 'main' },
  { href: '/templates', label: 'Templates', Icon: IconTemplates, group: 'main' },
  { href: '/broadcasts', label: 'Broadcasts', Icon: IconBroadcasts, group: 'main' },
  { href: '/chatbot', label: 'AI Chatbot', Icon: IconChatbot, group: 'main' },
  { href: '/pipelines', label: 'Pipelines', Icon: IconPipelines, group: 'more' },
  { href: '/flows', label: 'Flows', Icon: IconFlows, group: 'more' },
  { href: '/timeline', label: 'Timeline', Icon: IconClock, group: 'more' },
  { href: '/segments', label: 'Segments', Icon: IconSegments, group: 'more' },
  { href: '/analytics', label: 'Analytics', Icon: IconAnalytics, group: 'more' },
  { href: '/catalog', label: 'Catalog', Icon: IconCatalog, group: 'shop' },
  { href: '/carts', label: 'Abandoned carts', Icon: IconCarts, group: 'shop' },
  { href: '/stock-alerts', label: 'Stock alerts', Icon: IconBell, group: 'shop' },
  { href: '/popup', label: 'Popup', Icon: IconPopup, group: 'shop' },
  { href: '/integrations', label: 'Integrations', Icon: IconIntegrations, group: 'end' },
  { href: '/settings', label: 'Settings', Icon: IconSettings, group: 'end' },
]

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`)

/** Which folded groups are open. The page somebody is on is never hidden. */
export function useFolds(pathname: string) {
  const here = NAV_ITEMS.find((n) => isActive(pathname, n.href))?.group
  const [open, setOpen] = useState<NavGroup[]>(here === 'more' || here === 'shop' ? [here] : [])
  useEffect(() => {
    if (here === 'more' || here === 'shop') setOpen((o) => (o.includes(here) ? o : [...o, here]))
  }, [here])
  return { open, toggle: (g: NavGroup) => setOpen((o) => (o.includes(g) ? o.filter((x) => x !== g) : [...o, g])) }
}

export function Sidebar({
  expanded,
  onToggle,
  unread,
}: {
  expanded: boolean
  onToggle: () => void
  unread: number
}) {
  const pathname = usePathname()
  const folds = useFolds(pathname)
  const list = useRef<HTMLElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [pathname])

  const row = ({ href, label, Icon, badgeKey }: NavItem) => {
    const active = isActive(pathname, href)
    const badge = badgeKey === 'unread' && unread > 0 ? (unread > 99 ? '99+' : String(unread)) : null
    return (
      <Link
        key={href}
        href={href}
        title={expanded ? undefined : label}
        aria-label={badge ? `${label}, ${badge} unread` : label}
        aria-current={active ? 'page' : undefined}
        className={`flex items-center gap-[11px] rounded-lg px-2.5 py-[9px] text-[13.5px] whitespace-nowrap no-underline transition-colors hover:!text-white ${active ? 'bg-white/10' : 'hover:bg-white/[.08]'}`}
        style={{ color: active ? '#FFFFFF' : '#B6BDC6', fontWeight: active ? 600 : 500 }}
      >
        <span className="relative flex w-5 min-w-5">
          <Icon size={20} />
          {badge && !expanded && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full" style={{ background: '#22C55E' }} />}
        </span>
        {expanded && (
          <>
            <span className="flex-1">{label}</span>
            {badge && <span className="rounded-full px-[7px] py-px text-[11px] font-bold text-white" style={{ background: 'var(--w-btn)' }}>{badge}</span>}
          </>
        )}
      </Link>
    )
  }
  const items = (g: NavGroup) => NAV_ITEMS.filter((n) => n.group === g).map(row)

  return (
    <div
      data-r="rail"
      className="flex flex-col overflow-hidden transition-[width,min-width] duration-200"
      style={{ width: expanded ? 232 : 64, minWidth: expanded ? 232 : 64, background: '#0B1F16' }}
    >
      <div className="flex items-center gap-2.5 px-4 pt-[18px] pb-3.5">
        <div
          className="flex h-8 w-8 min-w-8 items-center justify-center rounded-[9px]"
          style={{ background: '#16A34A' }}
        >
          <IconWhatsApp size={18} style={{ color: '#fff' }} />
        </div>
        {expanded && (
          <div
            className="text-[19px] font-extrabold tracking-[-0.02em] text-white"
            style={{ fontFamily: "'Manrope', sans-serif" }}
          >
            {APP_NAME}
          </div>
        )}
      </div>

      <nav ref={list} aria-label="Screens" className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-1.5">
        {items('main')}
        {NAV_FOLDS.map(([g, label]) => {
          const open = folds.open.includes(g)
          return (
            <div key={g} className="flex flex-col gap-0.5">
              <button
                onClick={() => folds.toggle(g)}
                aria-expanded={open}
                title={expanded ? undefined : label}
                aria-label={label}
                className="mt-1 flex cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 py-[7px] text-[12px] font-semibold hover:!text-white"
                style={{ color: '#9CA3AF' }}
              >
                {expanded && <span className="flex-1 text-left">{label}</span>}
                {open ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
              </button>
              {open && items(g)}
            </div>
          )
        })}
      </nav>
      <div className="flex flex-col gap-0.5 px-2.5 py-1.5" style={{ borderTop: '1px solid rgba(255,255,255,.08)' }}>{items('end')}</div>

      <button
        onClick={onToggle}
        className="flex cursor-pointer items-center gap-2.5 border-0 bg-transparent px-4 py-3 text-[12.5px] transition-colors hover:text-white"
        style={{ borderTop: '1px solid rgba(255,255,255,.08)', color: '#9CA3AF' }}
      >
        {expanded ? <IconChevronLeft size={18} /> : <IconChevronRight size={18} />}
        {expanded && <span>Collapse</span>}
      </button>
    </div>
  )
}
