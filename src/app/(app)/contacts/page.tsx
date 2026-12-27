'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Button, Card, EmptyState, ErrorState, Input, Modal, Page, PageHeader, Pill, Select,
  Table, TableSkeleton, Td, Th, ToastProvider, money, num, relTime, shortDate, useAsk, useToast,
} from '@/components/ui'
import {
  IconContacts, IconDownload, IconFilter, IconPlus, IconSearch, IconUpload, IconX,
} from '@/components/icons'
import { useBlockNumber } from '@/components/useBlockNumber'
import { SegmentBuilder, emptyDefinition, useSegmentPreview, RfmPill } from '@/components/SegmentBuilder'
import { SEGMENT_LABEL, STAGE_TONE, stageDef, type Segment, type StageKey } from '@/lib/b2b/facts'
import { avatarColors, contactAddress, formatPhone, initialsOf } from '@/lib/phone'
import type { SegmentDefinition } from '@/lib/types'
import { BusinessCard } from '../inbox/BusinessCard'

export default function ContactsPage() {
  return (
    <ToastProvider>
      <Suspense fallback={null}>
        <ContactsScreen />
      </Suspense>
    </ToastProvider>
  )
}

function ContactsScreen() {
  const toast = useToast()
  const ask = useAsk()
  const params = useSearchParams()

  const [rows, setRows] = useState<any[] | null>(null)
  const [total, setTotal] = useState(0)
  /** Spending, orders and buyer groups say something only while shop orders come in. */
  const [shop, setShop] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [page, setPage] = useState(0)
  const [q, setQ] = useState(params.get('q') ?? '')
  const [segmentId, setSegmentId] = useState(params.get('segment') ?? '')
  const [tagId, setTagId] = useState('')
  const [error, setError] = useState('')

  const [tags, setTags] = useState<any[]>([])
  const [segments, setSegments] = useState<any[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const [addOpen, setAddOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [adhoc, setAdhoc] = useState<SegmentDefinition | null>(null)
  /** The rows come from the advanced filter instead of the list. */
  const [matched, setMatched] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)

  const getPage = useCallback(async (nr: number, size?: number) => {
    const url = new URL('/api/contacts', window.location.origin)
    url.searchParams.set('page', String(nr))
    if (size) url.searchParams.set('size', String(size))
    if (q) url.searchParams.set('q', q)
    if (segmentId) url.searchParams.set('segment', segmentId)
    if (tagId) url.searchParams.set('tag', tagId)
    const res = await fetch(url, { cache: 'no-store' })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error)
    return json
  }, [q, segmentId, tagId])

  const load = useCallback(async () => {
    setError('')
    try {
      const json = await getPage(page)
      setMatched(false)
      setRows(json.contacts)
      setTotal(json.total)
      setShop(json.shop)
    } catch (e: any) {
      setError(e.message)
      setRows([])
    }
  }, [getPage, page])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    Promise.all([
      fetch('/api/tags').then((r) => r.json()),
      fetch('/api/segments').then((r) => r.json()),
    ]).then(([t, s]) => {
      setTags(t.tags ?? [])
      setSegments(s.segments ?? [])
    })
  }, [])

  // Debounce the search box so typing does not fire a request per keystroke.
  const [searchInput, setSearchInput] = useState(q)
  // The search at the top of the app comes in through the address.
  const asked = params.get('q')
  useEffect(() => {
    if (asked !== null) setSearchInput(asked)
  }, [asked])
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(searchInput)
      setPage(0)
    }, 350)
    return () => clearTimeout(t)
  }, [searchInput])

  /**
   * Tags are created here, on demand. Nothing else in the app creates one, so
   * without this the tag dropdowns are a dead end on a new account: they hold
   * only the placeholder, and clicking does nothing.
   */
  async function createTag(): Promise<string | null> {
    const name = await ask({ title: 'New tag', yes: 'Create', field: { label: 'Name of the tag' } })
    if (!name) return null

    // The unique constraint is (user_id, name) and case-SENSITIVE, so "vip"
    // and "VIP" would both be accepted as separate tags. Reuse the existing
    // one instead — two tags that read the same are never what was meant.
    const existing = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
    if (existing) return existing.id

    const res = await fetch('/api/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    const json = await res.json()
    if (!res.ok) {
      toast(json.error ?? 'Could not create the tag', 'red')
      return null
    }
    // POST returns the raw row; GET adds a usage count. Normalise so the two
    // shapes stay interchangeable in state.
    const tag = { id: json.tag.id, name: json.tag.name, color: json.tag.color, count: 0 }
    setTags((prev) => [...prev, tag].sort((a, b) => a.name.localeCompare(b.name)))
    return tag.id as string
  }

  async function bulk(action: string, tag?: string) {
    const ids = [...selected]
    if (!ids.length) return
    const many = `${num(ids.length)} ${ids.length === 1 ? 'contact' : 'contacts'}`
    if (action === 'delete' && (await ask({ title: `Delete ${many}?`, body: 'Their chats and notes are deleted too. This cannot be undone.', yes: `Delete ${many}`, danger: true })) === null) return
    if (action === 'opt_out' && (await ask({ title: `Stop all messages to ${many}?`, body: 'They get no automatic message, no broadcast and no answer from the AI any more.', yes: 'Stop messages', danger: true })) === null) return

    const res = await fetch('/api/contacts/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, action, tag_id: tag }),
    })
    const json = await res.json()
    toast(res.ok ? `${many} ${action === 'delete' ? 'deleted' : 'updated'}` : json.error, res.ok ? 'green' : 'red')
    setSelected(new Set())
    load()
  }

  /** Everybody the search and the filters match, not only the page on the screen. */
  async function exportCsv() {
    setExporting(true)
    const all: any[] = []
    try {
      if (matched) all.push(...(rows ?? []))
      else for (let nr = 0; ; nr++) {
        const json = await getPage(nr, EXPORT_PAGE)
        all.push(...json.contacts)
        if (json.contacts.length < EXPORT_PAGE) break
      }
    } catch {
      toast('The export stopped half way, so no file was saved. Try again.', 'red')
      return
    } finally {
      setExporting(false)
    }
    const header = ['name', 'phone', 'email', 'business', 'type', 'stage', 'company', 'country', 'city', 'opt_in_status', ...(shop ? ['lifetime_spent', 'orders_count', 'rfm_segment'] : [])]
    const value = (r: any, h: string) => (h === 'business' ? r.lead?.business_name : h === 'type' ? r.lead?.segment && SEGMENT_LABEL[r.lead.segment as Segment] : h === 'stage' ? r.lead && stageDef(r.lead.stage).name : r[h])
    // A leading = + - @ would be run as a formula by Excel.
    const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`
    const lines = [header.join(','), ...all.map((r) => header.map((h) => cell(value(r, h))).join(','))]
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `leadnest-contacts-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
    toast(`${num(all.length)} contacts exported`)
  }

  const pages = Math.ceil(total / 50)

  return (
    <Page>
      <PageHeader
        title="Contacts"
        subtitle={
          rows
            ? `${num(total)} total${segmentId ? ` in "${segments.find((s) => s.id === segmentId)?.name ?? 'segment'}"` : ''}`
            : 'Loading…'
        }
        actions={
          <>
            <Button data-r="hide" onClick={() => setImportOpen(true)}>
              <IconUpload size={13} /> Import CSV
            </Button>
            <Button onClick={exportCsv} loading={exporting} disabled={!rows?.length}>
              <IconDownload size={13} /> Export
            </Button>
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              <IconPlus size={14} /> Add contact
            </Button>
          </>
        }
      />

      {/* toolbar */}
      <Card padding={12} className="mb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border px-3 py-[7px]"
            style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)' }}
          >
            <IconSearch size={14} style={{ color: '#6B7280' }} />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, phone, email…"
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
            />
          </div>

          <select
            value={segmentId}
            onChange={(e) => {
              setSegmentId(e.target.value)
              setPage(0)
            }}
            className="cursor-pointer rounded-lg border px-2.5 py-[7px] text-[12.5px]"
            style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
          >
            <option value="">All segments</option>
            {segments.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.member_count})
              </option>
            ))}
          </select>

          <select
            value={tagId}
            onChange={(e) => {
              setTagId(e.target.value)
              setPage(0)
            }}
            className="cursor-pointer rounded-lg border px-2.5 py-[7px] text-[12.5px]"
            style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
          >
            <option value="">All tags</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          <Button onClick={() => { setAdhoc(adhoc ? null : emptyDefinition()); setFilterOpen(!filterOpen) }}>
            <IconFilter size={13} /> Advanced filter
          </Button>
        </div>

        {filterOpen && adhoc && (
          <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--w-border)' }}>
            <AdhocFilter definition={adhoc} onChange={setAdhoc} tags={tags} onApplied={(ids) => {
              setRows(ids)
              setTotal(ids.length)
              setMatched(true)
            }} />
          </div>
        )}
      </Card>

      {/* bulk bar */}
      {selected.size > 0 && (
        <Card padding={10} className="mb-3.5" style={{ background: 'var(--w-greentint)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold" style={{ color: 'var(--w-green-text)' }}>
              {selected.size} selected
            </span>
            <select
              value=""
              onChange={async (e) => {
                const choice = e.target.value
                e.target.value = '' // a <select> that acts as a menu must not stay on its pick
                if (!choice) return
                const tagId = choice === '__new' ? await createTag() : choice
                if (tagId) bulk('tag', tagId)
              }}
              className="cursor-pointer rounded-lg border px-2 py-1 text-[12.5px]"
              style={{ background: 'var(--w-card)', color: 'var(--w-text)', borderColor: 'var(--w-border)' }}
            >
              <option value="">{tags.length ? 'Add tag…' : 'Add tag… (none yet)'}</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              <option value="__new">+ Create a new tag…</option>
            </select>
            <Button size="sm" onClick={() => bulk('opt_out')}>
              Stop messages
            </Button>
            <Button size="sm" variant="danger" onClick={() => bulk('delete')}>
              Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} style={{ marginLeft: 'auto' }}>
              <IconX size={13} /> Clear
            </Button>
          </div>
        </Card>
      )}

      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      <Card padding={0}>
        {!rows ? (
          <TableSkeleton rows={8} cols={6} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<IconContacts size={32} />}
            title={q || segmentId || tagId ? 'No contacts match' : 'No contacts yet'}
            body={
              q || segmentId || tagId
                ? 'Try a different search or clear the filters.'
                : 'Contacts appear by themselves when someone writes to you or fills in the Meta form. You can also import a list.'
            }
            action={
              !q && !segmentId && !tagId ? (
                <Button variant="primary" onClick={() => setImportOpen(true)}>
                  Import a CSV
                </Button>
              ) : null
            }
          />
        ) : (
          <Table minWidth={shop ? 1100 : 860}>
            <thead>
              <tr>
                <Th width={36}>
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && selected.size === rows.length}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())
                    }
                    aria-label="Select everybody on this page"
                    className="cursor-pointer"
                    style={{ accentColor: '#16A34A' }}
                  />
                </Th>
                <Th>Name</Th>
                <Th>Business</Th>
                <Th>Stage</Th>
                <Th>Phone</Th>
                <Th>Tags</Th>
                {shop && <>
                  <Th align="right">Spent</Th>
                  <Th align="right">Orders</Th>
                  <Th>Last order</Th>
                  <Th>Buyer group</Th>
                </>}
                <Th>Messages</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const colors = avatarColors(c.phone)
                return (
                  <tr
                    key={c.id}
                    onClick={() => setDetailId(c.id)}
                    className="cursor-pointer"
                    style={{ background: selected.has(c.id) ? 'var(--w-greentint)' : undefined }}
                  >
                    <Td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${c.name || contactAddress(c)}`}
                        checked={selected.has(c.id)}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setSelected((prev) => {
                            const next = new Set(prev)
                            e.target.checked ? next.add(c.id) : next.delete(c.id)
                            return next
                          })
                        }
                        className="cursor-pointer"
                        style={{ accentColor: '#16A34A' }}
                      />
                    </Td>
                    <Td>
                      <span className="flex items-center gap-2">
                        <span
                          className="flex h-7 w-7 min-w-7 items-center justify-center rounded-full text-[11px] font-bold"
                          style={{ background: colors.bg, color: colors.fg }}
                        >
                          {initialsOf(c.name, c.phone)}
                        </span>
                        <span className="min-w-0">
                          <button onClick={() => setDetailId(c.id)} className="block min-h-0 max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium" style={{ color: 'var(--w-text)', minHeight: 0 }}>{c.name || '—'}</button>
                          {c.email && (
                            <span className="block truncate text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                              {c.email}
                            </span>
                          )}
                        </span>
                      </span>
                    </Td>
                    <Td>
                      <span className="block">{c.lead?.business_name || c.company || '—'}</span>
                      {c.lead?.segment && <span className="block text-[11.5px]" style={{ color: 'var(--w-muted)' }}>{SEGMENT_LABEL[c.lead.segment as Segment]}</span>}
                    </Td>
                    <Td>{c.lead ? <Pill tone={STAGE_TONE[c.lead.stage as StageKey]}>{stageDef(c.lead.stage).name}</Pill> : '—'}</Td>
                    <Td className="whitespace-nowrap">{c.phone ? formatPhone(c.phone) : '—'}</Td>
                    <Td>
                      <span className="flex flex-wrap gap-1">
                        {(c.tags ?? []).slice(0, 3).map((t: any) => (
                          <span
                            key={t.id}
                            className="rounded-full px-1.5 py-px text-[10.5px] font-semibold"
                            style={{ background: 'var(--w-greentint)', color: 'var(--w-green-text)' }}
                          >
                            {t.name}
                          </span>
                        ))}
                        {(c.tags ?? []).length > 3 && (
                          <span className="text-[10.5px]" style={{ color: 'var(--w-muted)' }}>
                            +{c.tags.length - 3}
                          </span>
                        )}
                      </span>
                    </Td>
                    {shop && <>
                      <Td align="right" className="font-semibold">
                        {money(c.lifetime_spent)}
                      </Td>
                      <Td align="right">{c.orders_count}</Td>
                      <Td style={{ color: 'var(--w-muted)' }}>{c.last_order_at ? shortDate(c.last_order_at) : '—'}</Td>
                      <Td>
                        <RfmPill tier={c.rfm_segment} />
                      </Td>
                    </>}
                    <Td>
                      <Pill
                        tone={
                          c.opt_in_status === 'opted_in' ? 'green' : c.opt_in_status === 'opted_out' ? 'red' : 'gray'
                        }
                      >
                        {CONSENT[c.opt_in_status] ?? 'Not asked'}
                      </Pill>
                    </Td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        )}

        {pages > 1 && (
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderTop: '1px solid var(--w-border)' }}
          >
            <span className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
              Page {page + 1} of {pages} · {num(total)} contacts
            </span>
            <div className="flex gap-1.5">
              <Button size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button size="sm" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {addOpen && (
        <AddContactModal
          tags={tags}
          onClose={() => setAddOpen(false)}
          onSaved={(merged) => {
            setAddOpen(false)
            toast(merged ? 'Matched an existing contact and updated it' : 'Contact added')
            load()
          }}
        />
      )}

      {importOpen && (
        <ImportModal
          tags={tags}
          onClose={() => setImportOpen(false)}
          onDone={(summary) => {
            toast(`${summary.created} added, ${summary.merged} merged, ${summary.skipped} skipped`)
            load()
          }}
        />
      )}

      {detailId && <ContactDrawer id={detailId} onClose={() => setDetailId(null)} onChanged={load} />}
    </Page>
  )
}

/* ------------------------------------------------------------------ */

function AdhocFilter({
  definition,
  onChange,
  tags,
  onApplied,
}: {
  definition: SegmentDefinition
  onChange: (d: SegmentDefinition) => void
  tags: any[]
  onApplied: (contacts: any[]) => void
}) {
  const { count, loading } = useSegmentPreview(definition)

  async function apply() {
    const res = await fetch('/api/segments/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ definition }),
    })
    const json = await res.json()
    // The preview returns a capped sample; fetch the full match set for the table.
    onApplied(json.sample ?? [])
  }

  return (
    <>
      <SegmentBuilder definition={definition} onChange={onChange} tags={tags} />
      <div className="mt-3 flex items-center gap-3">
        <span className="text-[13px] font-semibold" style={{ color: 'var(--w-green-text)' }}>
          {loading ? 'Counting…' : `${num(count ?? 0)} match`}
        </span>
        <Button size="sm" variant="primary" onClick={apply}>
          Show matches
        </Button>
        <span className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
          Save this as a segment to reuse it in a broadcast.
        </span>
      </div>
    </>
  )
}

function AddContactModal({
  tags,
  onClose,
  onSaved,
}: {
  tags: any[]
  onClose: () => void
  onSaved: (merged: boolean) => void
}) {
  const [form, setForm] = useState({ phone: '', name: '', email: '', company: '', country: '', city: '' })
  const [tagIds, setTagIds] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, tag_ids: tagIds }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error)
        return
      }
      onSaved(json.merged)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add contact"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save} disabled={!form.phone.trim()}>
            Save contact
          </Button>
        </>
      }
    >
      <div className="grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Input
          label="Phone *"
          value={form.phone}
          onChange={set('phone')}
          placeholder="+34 600 123 456"
          hint="Include the country code"
        />
        <Input label="Name" value={form.name} onChange={set('name')} />
        <Input label="Email" type="email" value={form.email} onChange={set('email')} />
        <Input label="Company" value={form.company} onChange={set('company')} />
        <Input label="Country" value={form.country} onChange={set('country')} />
        <Input label="City" value={form.city} onChange={set('city')} />
      </div>

      {tags.length > 0 && (
        <div className="mt-3">
          <span className="mb-1.5 block text-[12.5px] font-medium">Tags</span>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((t) => {
              const on = tagIds.includes(t.id)
              return (
                <button
                  key={t.id}
                  onClick={() => setTagIds((prev) => (on ? prev.filter((x) => x !== t.id) : [...prev, t.id]))}
                  className="cursor-pointer rounded-full border px-2.5 py-[3px] text-[12px] font-medium"
                  style={{
                    background: on ? 'var(--w-greentint)' : 'var(--w-card)',
                    color: on ? 'var(--w-green-text)' : 'var(--w-muted)',
                    borderColor: on ? '#BBF7D0' : 'var(--w-border)',
                  }}
                >
                  {t.name}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}

const EXPORT_PAGE = 500
const CONSENT: Record<string, string> = { opted_in: 'Agreed', opted_out: 'Said stop' }
/** What happened, as written in consent_events. The form agrees to an answer on their request, not to offers. */
const CONSENT_EVENT: Record<string, string> = {
  opt_in: 'Agreed', opt_out: 'Said stop', resubscribe: 'Taken off the stop list', lead_contact: 'Asked us to contact them', lead_calls: 'Agreed to phone calls, also by an AI voice',
}

const IMPORT_FIELDS = [
  { key: 'ignore', label: '— skip this column —' },
  { key: 'phone', label: 'Phone (required)' },
  { key: 'name', label: 'Name' },
  { key: 'email', label: 'Email' },
  { key: 'company', label: 'Company' },
  { key: 'country', label: 'Country' },
  { key: 'city', label: 'City' },
  { key: 'postcode', label: 'Postcode' },
  { key: 'locale', label: 'Language' },
  { key: 'tag', label: 'Tag (per row)' },
]

function ImportModal({
  tags,
  onClose,
  onDone,
}: {
  tags: any[]
  onClose: () => void
  onDone: (summary: { created: number; merged: number; skipped: number }) => void
}) {
  const [rows, setRows] = useState<Record<string, string>[]>([])
  const [headers, setHeaders] = useState<string[]>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [tagAll, setTagAll] = useState<string[]>([])
  const [replaceTags, setReplaceTags] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0) // data rows already sent
  const [result, setResult] = useState<any>(null)
  const [error, setError] = useState('')

  function parse(text: string) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim())
    if (!lines.length) return

    const split = (line: string) => {
      const out: string[] = []
      let cur = ''
      let quoted = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (ch === '"') {
          if (quoted && line[i + 1] === '"') {
            cur += '"'
            i++
          } else quoted = !quoted
        } else if (ch === ',' && !quoted) {
          out.push(cur)
          cur = ''
        } else cur += ch
      }
      out.push(cur)
      return out.map((c) => c.trim())
    }

    const head = split(lines[0])
    const body = lines.slice(1).map((line) => {
      const cells = split(line)
      return Object.fromEntries(head.map((h, i) => [h, cells[i] ?? '']))
    })

    setHeaders(head)
    setRows(body)

    // Guess the mapping from the header names.
    const guess: Record<string, string> = {}
    for (const h of head) {
      const key = h.toLowerCase().replace(/[^a-z]/g, '')
      if (['phone', 'telefono', 'mobile', 'whatsapp', 'movil'].some((k) => key.includes(k))) guess[h] = 'phone'
      else if (['name', 'nombre', 'fullname'].some((k) => key.includes(k))) guess[h] = 'name'
      else if (key.includes('email') || key.includes('correo')) guess[h] = 'email'
      else if (key.includes('company') || key.includes('empresa')) guess[h] = 'company'
      else if (key.includes('country') || key.includes('pais')) guess[h] = 'country'
      else if (key.includes('city') || key.includes('ciudad')) guess[h] = 'city'
      else if (key.includes('tag') || key.includes('etiqueta')) guess[h] = 'tag'
      else guess[h] = 'ignore'
    }
    setMapping(guess)
  }

  /**
   * The file goes up in slices, not one giant request. A single request
   * holding thousands of rows was the old failure mode: past the function's
   * time limit it died mid-file, half imported, no report. Slices keep every
   * request small, survive a flaky connection (each retries on its own), and
   * make the progress bar honest.
   */
  const SLICE = 1000

  async function run() {
    setError('')
    setBusy(true)
    setProgress(0)

    const totals = { created: 0, merged: 0, skipped: 0, errors: [] as any[], tagsCreated: 0, tagWarning: null as string | null }
    let jobId: string | null = null

    try {
      for (let offset = 0; offset < rows.length; offset += SLICE) {
        const slice = rows.slice(offset, offset + SLICE)
        let done = false
        let lastError = ''

        for (let attempt = 0; attempt < 3 && !done; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 1500 * 2 ** (attempt - 1)))
          try {
            const res: Response = await fetch('/api/contacts/import', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                rows: slice,
                mapping,
                tag_ids: tagAll,
                replace_tags: replaceTags,
                job_id: jobId,
                row_offset: offset,
                total_rows: rows.length,
                final: offset + SLICE >= rows.length,
              }),
            })
            const json: any = await res.json()
            if (!res.ok) {
              lastError = json.error ?? `HTTP ${res.status}`
              // A 4xx repeats identically on every retry AND every later
              // slice (bad mapping, say) — stop the whole import and say why.
              if (res.status < 500) {
                setError(lastError)
                return
              }
              continue
            }
            jobId = json.job_id ?? jobId
            totals.created += json.created ?? 0
            totals.merged += json.merged ?? 0
            totals.skipped += json.skipped ?? 0
            totals.errors.push(...(json.errors ?? []))
            totals.tagsCreated += json.tagsCreated ?? 0
            if (json.tagWarning) totals.tagWarning = json.tagWarning
            done = true
          } catch {
            lastError = 'Network error'
          }
        }

        if (!done) {
          // Three failures for this slice — report its rows and carry on, so
          // one bad patch of network doesn't waste the rest of the file.
          totals.skipped += slice.length
          totals.errors.push({
            row: offset + 2,
            phone: '—',
            reason: `Rows ${offset + 2}–${offset + slice.length + 1} failed after 3 attempts: ${lastError}`,
          })
        }

        setProgress(Math.min(offset + SLICE, rows.length))
      }

      totals.errors = totals.errors.slice(0, 100)
      setResult(totals)
      onDone(totals)
    } finally {
      setBusy(false)
    }
  }

  const hasPhone = Object.values(mapping).includes('phone')

  return (
    <Modal
      open
      // Closing mid-import would orphan the upload loop with no way to see
      // how far it got — the bar has to finish (or fail) first.
      onClose={busy ? () => {} : onClose}
      title="Import contacts from CSV"
      width={640}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={run} disabled={!rows.length || !hasPhone}>
              Import {rows.length ? `${num(rows.length)} rows` : ''}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            {[
              ['Added', result.created, '#16A34A'],
              ['Merged', result.merged, '#2563EB'],
              ['Skipped', result.skipped, '#EF4444'],
            ].map(([label, value, color]) => (
              <div
                key={label as string}
                className="rounded-lg border p-3 text-center"
                style={{ borderColor: 'var(--w-border)', background: 'var(--w-card2)' }}
              >
                <div className="text-[22px] font-bold" style={{ color: color as string }}>
                  {num(value as number)}
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                  {label as string}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
            Rows whose phone matched an existing contact were merged rather than duplicated.
            {result.tagsCreated > 0 && ` ${result.tagsCreated} tag(s) came from the file.`}
          </div>

          {result.tagWarning && (
            <div
              className="mt-2 rounded-lg px-3 py-2 text-[12.5px]"
              style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
            >
              {result.tagWarning}
            </div>
          )}

          {result.errors?.length > 0 && (
            <>
              <div className="mt-4 mb-1.5 text-[12.5px] font-semibold">Skipped rows</div>
              <div className="max-h-48 overflow-y-auto rounded-lg border" style={{ borderColor: 'var(--w-border)' }}>
                <Table>
                  <thead>
                    <tr>
                      <Th width={60}>Row</Th>
                      <Th>Phone</Th>
                      <Th>Reason</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((e: any, i: number) => (
                      <tr key={i}>
                        <Td>{e.row}</Td>
                        <Td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{e.phone || '—'}</Td>
                        <Td style={{ color: 'var(--w-error-text)' }}>{e.reason}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          {rows.length === 0 ? (
            <label
              className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-6 py-12 text-center"
              style={{ borderColor: 'var(--w-border)' }}
            >
              <IconUpload size={26} style={{ color: 'var(--w-muted)' }} />
              <span className="text-[13.5px] font-semibold">Choose a CSV file</span>
              <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>
                Only <b>phone</b> is required. name, email, company, country, city and tag are optional.
              </span>
              <span className="text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                A <b>tag</b> column is applied per row and created if it does not exist yet. Separate
                several with a comma: <code style={{ fontFamily: "'JetBrains Mono', monospace" }}>VIP;Madrid</code>
              </span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  const reader = new FileReader()
                  reader.onload = () => parse(String(reader.result ?? ''))
                  reader.readAsText(file)
                }}
              />
            </label>
          ) : (
            <>
              <div className="mb-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                Found <b style={{ color: 'var(--w-text)' }}>{num(rows.length)}</b> rows. Map each column:
              </div>

              <div className="max-h-64 overflow-y-auto">
                {headers.map((h) => (
                  <div key={h} className="mb-2 flex items-center gap-2">
                    <span className="w-1/2 truncate text-[12.5px] font-medium">{h}</span>
                    <select
                      value={mapping[h] ?? 'ignore'}
                      onChange={(e) => setMapping((m) => ({ ...m, [h]: e.target.value }))}
                      className="w-1/2 cursor-pointer rounded-lg border px-2 py-1.5 text-[12.5px]"
                      style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
                    >
                      {IMPORT_FIELDS.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {!hasPhone && (
                <div
                  className="mt-2 rounded-lg px-3 py-2 text-[12.5px]"
                  style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
                >
                  Map one column to <b>Phone</b> to continue.
                </div>
              )}

              {tags.length > 0 && (
                <div className="mt-3">
                  <span className="mb-1.5 block text-[12.5px] font-medium">Tag every imported contact</span>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((t) => {
                      const on = tagAll.includes(t.id)
                      return (
                        <button
                          key={t.id}
                          onClick={() => setTagAll((p) => (on ? p.filter((x) => x !== t.id) : [...p, t.id]))}
                          className="cursor-pointer rounded-full border px-2.5 py-[3px] text-[12px] font-medium"
                          style={{
                            background: on ? 'var(--w-greentint)' : 'var(--w-card)',
                            color: on ? 'var(--w-green-text)' : 'var(--w-muted)',
                            borderColor: on ? '#BBF7D0' : 'var(--w-border)',
                          }}
                        >
                          {t.name}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <label className="mt-3 flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={replaceTags}
                  onChange={(e) => setReplaceTags(e.target.checked)}
                  className="mt-0.5 h-4 w-4 cursor-pointer"
                  style={{ accentColor: '#16A34A' }}
                />
                <span className="text-[12.5px] leading-relaxed">
                  <b>Replace existing tags.</b> A contact that gets a tag from this file loses its old
                  tags and keeps only the new ones — use this when a re-upload moves people from one
                  list to another. Rows without a tag leave their contact untouched.
                </span>
              </label>
            </>
          )}

          {busy && (
            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between text-[12px]" style={{ color: 'var(--w-muted)' }}>
                <span>Importing — keep this window open…</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {num(progress)} / {num(rows.length)}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full" style={{ background: 'var(--w-card2)' }}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${rows.length ? Math.round((progress / rows.length) * 100) : 0}%`,
                    background: 'var(--w-btn)',
                  }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
              {error}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

const DETAILS = [['name', 'Name'], ['email', 'Email'], ['company', 'Company'], ['city', 'City'], ['postcode', 'Postal code']] as const

/** One contact: who it is, and the way to their chat and their lead. */
function ContactDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const ask = useAsk()
  const router = useRouter()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [form, setForm] = useState<Record<string, string> | null>(null)
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch(`/api/contacts/${id}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
    } catch (e: any) {
      setError(e.message || 'Could not load')
    }
  }, [id])
  useEffect(() => {
    load()
  }, [load])

  const c = data?.contact
  const stopped = c?.opt_in_status === 'opted_out'
  const block = useBlockNumber()

  async function send(url: string, method: string, body: unknown, key: string) {
    setBusy(key)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      return json
    } catch (e: any) {
      toast(e.message || 'That did not work. Try again.', 'red')
      return null
    } finally {
      setBusy('')
    }
  }

  async function openChat() {
    const json = await send('/api/conversations', 'POST', { contact_id: id }, 'chat')
    if (json) router.push(`/inbox?${c.phone ? '' : 'ch=email&'}c=${json.conversation_id}`)
  }

  async function save() {
    if (!(await send(`/api/contacts/${id}`, 'PATCH', form, 'save'))) return
    toast('Saved')
    setForm(null)
    load()
    onChanged()
  }

  async function changeConsent() {
    const sure = await ask(stopped
      ? { title: 'Write to them again?', body: 'Do this only if they told you that they want your messages again.', yes: 'Yes, they agreed', danger: true }
      : { title: 'Stop all messages to them?', body: 'They get no automatic message, no broadcast and no answer from the AI any more.', yes: 'Stop messages', danger: true })
    if (sure === null || !(await send(`/api/contacts/${id}`, 'PATCH', { opt_in_status: stopped ? 'opted_in' : 'opted_out' }, 'consent'))) return
    toast('Saved')
    load()
    onChanged()
  }

  return (
    <Modal
      open onClose={onClose} title={c?.name || data?.lead?.business_name || 'Contact'} width={600}
      footer={form ? (
        <>
          <Button onClick={() => setForm(null)}>Cancel</Button>
          <Button variant="primary" loading={busy === 'save'} onClick={save}>Save</Button>
        </>
      ) : c && (
        <>
          <Button onClick={() => setForm(Object.fromEntries(DETAILS.map(([k]) => [k, c[k] ?? ''])))}>Edit</Button>
          {data.lead && <Link href={`/leads?id=${data.lead.id}`}><Button>Open lead</Button></Link>}
          <Button variant="primary" loading={busy === 'chat'} onClick={openChat}>Open chat</Button>
        </>
      )}
    >
      {error ? <ErrorState error={error} onRetry={load} /> : !data ? (
        <TableSkeleton rows={5} cols={2} />
      ) : form ? (
        <div className="flex flex-col gap-3">
          {DETAILS.map(([k, label]) => <Input key={k} label={label} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />)}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
            {c.phone && <span>{formatPhone(c.phone)}</span>}
            {c.email && <span>{c.email}</span>}
            <Pill tone={stopped ? 'red' : c.opt_in_status === 'opted_in' ? 'green' : 'gray'}>{CONSENT[c.opt_in_status] ?? 'Not asked'}</Pill>
            {c.is_blocked && <Pill tone="red">Blocked</Pill>}
            <Button size="sm" loading={busy === 'consent'} onClick={changeConsent} style={{ marginLeft: 'auto' }}>
              {stopped ? 'Write to them again' : 'Stop messages'}
            </Button>
            {c.phone && (
              <Button size="sm" onClick={async () => { if (await block(c.phone, !c.is_blocked, c.name)) { load(); onChanged() } }}>{c.is_blocked ? 'Unblock' : 'Block'}</Button>
            )}
          </div>

          {data.lead && <BusinessCard lead={data.lead} orders={data.b2b_orders} />}

          {data.orders.length > 0 && (
            <div>
              <Heading>Shop orders · {money(c.lifetime_spent)} in {num(c.orders_count)}</Heading>
              {data.orders.slice(0, 5).map((o: any) => (
                <div key={o.id} className="flex justify-between py-1.5 text-[12.5px]" style={{ borderBottom: '1px solid var(--w-border)' }}>
                  <span>{o.order_number || o.shopify_order_id}</span>
                  <span>{money(o.total_price, o.currency)} · {shortDate(o.shopify_created_at)}</span>
                </div>
              ))}
            </div>
          )}

          <div>
            <Heading>Agreed to messages</Heading>
            {data.consent.length === 0 ? (
              <div className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>Nothing recorded yet.</div>
            ) : data.consent.map((e: any) => (
              <div key={e.id} className="py-1 text-[12.5px]">
                <b>{CONSENT_EVENT[e.event] ?? e.event}</b> · {e.source === 'manual' ? 'changed by the team' : e.source ?? 'source not known'} ·{' '}
                <span style={{ color: 'var(--w-muted)' }}>{relTime(e.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  )
}

function Heading({ children }: { children: React.ReactNode }) {
  return <div className="mb-1 text-[12.5px] font-semibold" style={{ color: 'var(--w-muted)' }}>{children}</div>
}
