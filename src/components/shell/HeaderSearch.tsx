'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { IconSearch } from '@/components/icons'

/** Searches the contacts. On the Contacts screen itself it always shows what is being searched there. */
export function HeaderSearch() {
  return (
    <Suspense>
      <Search />
    </Suspense>
  )
}

function Search() {
  const router = useRouter()
  const pathname = usePathname()
  const current = useSearchParams().get('q') ?? ''
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => setQuery(pathname === '/contacts' ? current : ''), [pathname, current])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return
      e.preventDefault()
      field.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <form
      data-r="hide"
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        const q = query.trim()
        if (q || pathname === '/contacts') router.push(q ? `/contacts?q=${encodeURIComponent(q)}` : '/contacts')
      }}
      className="w-field flex w-[320px] items-center gap-2 rounded-lg border px-3 py-[7px]"
      style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)' }}
    >
      <IconSearch size={15} style={{ color: 'var(--w-muted)' }} />
      <input
        ref={field}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a contact by name, phone or email"
        aria-label="Find a contact"
        className="min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
      />
      <kbd className="whitespace-nowrap rounded border px-1.5 text-[10.5px]" style={{ borderColor: 'var(--w-border)', color: 'var(--w-muted)', fontFamily: 'inherit' }}>
        Ctrl K
      </kbd>
    </form>
  )
}
