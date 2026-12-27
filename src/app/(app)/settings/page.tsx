'use client'

import { useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import {
  Button, Card, CardTitle, ErrorState, Input, Modal, Page, PageHeader, Pill, Select,
  Table, TableSkeleton, Td, Th, Textarea, Toggle, ToastProvider, relTime, shortDate, useAsk, useToast,
} from '@/components/ui'
import { IconPlus, IconTrash } from '@/components/icons'
import { useBlockNumber } from '@/components/useBlockNumber'
import { PhoneApp } from '@/components/phone/PhoneApp'
import { OfferForm } from './OfferForm'
import { formatPhone } from '@/lib/phone'

const EMAIL_WHY: Record<string, string> = {
  stop: 'Asked us to stop', unsubscribe: 'Unsubscribed', bounce: 'The address does not work', complaint: 'Marked our email as spam',
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const TIMEZONES = [
  'Europe/Madrid', 'Europe/London', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Berlin',
  'America/New_York', 'America/Mexico_City', 'America/Bogota', 'America/Sao_Paulo',
  'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'UTC',
]

const SECTIONS = ['Business profile', 'Offer', 'Phone app', 'Business hours', 'Team', 'Quick replies', 'Blocked numbers', 'People who said stop', 'Danger zone'] as const
/** /settings?s=quick opens that part. */
const LINK: Record<string, (typeof SECTIONS)[number]> = { offer: 'Offer', phone: 'Phone app', quick: 'Quick replies', blocked: 'Blocked numbers', stop: 'People who said stop' }
/** The parts with fields that wait for the Save button. Everywhere else a change is saved at once. */
const WITH_SAVE = ['Business profile', 'Business hours']

/** Always 24 hours, whatever the language of the browser. */
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)

export default function SettingsPage() {
  return (
    <ToastProvider>
      <SettingsScreen />
    </ToastProvider>
  )
}

function SettingsScreen() {
  const toast = useToast()
  const ask = useAsk()
  const block = useBlockNumber()
  const [toBlock, setToBlock] = useState('')
  const link = useSearchParams().get('s')
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [section, setSection] = useState<(typeof SECTIONS)[number]>('Business profile')
  const [wipeOpen, setWipeOpen] = useState(false)
  const [form, setForm] = useState<any>(null)
  /** The form as it was last saved. */
  const [saved, setSaved] = useState<any>({})
  const [saving, setSaving] = useState(false)
  const [agentModal, setAgentModal] = useState(false)
  const [cannedModal, setCannedModal] = useState<any>(null)

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/settings', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
      const stored = { ...json.settings, full_name: json.profile?.full_name ?? '' }
      setSaved(stored)
      // Loading the lists again must not take away what is being typed.
      setForm((f: any) => f ?? stored)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    if (link && LINK[link]) setSection(LINK[link])
  }, [link])

  const changed: any = Object.fromEntries(Object.entries(form ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k])))
  const dirty = Object.keys(changed).length > 0

  async function remove(url: string, done: string) {
    const res = await fetch(url, { method: 'DELETE' }).catch(() => null)
    if (res?.ok) toast(done)
    else toast('Could not delete it. Try again.', 'red')
    load()
  }

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))

  async function save() {
    setSaving(true)
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changed),
      })
      const json = await res.json()
      toast(res.ok ? 'Settings saved' : json.error, res.ok ? 'green' : 'red')
      if (res.ok) setSaved(form)
    } catch {
      toast('Not saved: no connection. Try again.', 'red')
    } finally {
      setSaving(false)
    }
  }

  const hours: any[] = form?.business_hours?.length
    ? form.business_hours
    : DAYS.map((_, i) => ({ day: i, open: '09:00', close: '18:00', closed: i === 0 || i === 6 }))

  const blocked = (data?.suppression ?? []).filter((s: any) => s.blocked_at)
  /** Blocked by the team is not the same as asked us to stop. Somebody can be both. */
  const stops = (data?.suppression ?? []).filter((s: any) => s.reason !== 'blocked')

  return (
    <Page>
      <PageHeader
        title="Settings"
        subtitle="Business profile, offer, hours, team and safety lists"
        actions={(dirty || WITH_SAVE.includes(section)) && (
          <>
            {dirty && <span className="self-center"><Pill tone="amber">Not saved yet</Pill></span>}
            <Button variant="primary" loading={saving} onClick={save} disabled={!dirty}>
              Save changes
            </Button>
          </>
        )}
      />

      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      <div className="mb-4 flex flex-wrap gap-1.5">
        {SECTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setSection(s)}
            aria-pressed={section === s}
            className="cursor-pointer rounded-full border px-3 py-1 text-[12.5px] font-medium"
            style={{
              background: section === s ? 'var(--w-btn)' : 'var(--w-card)',
              color: section === s ? '#fff' : 'var(--w-muted)',
              borderColor: section === s ? 'var(--w-btn)' : 'var(--w-border)',
            }}
          >
            {s}
          </button>
        ))}
      </div>

      {section === 'Offer' ? (
        <OfferForm />
      ) : section === 'Phone app' ? (
        <PhoneApp />
      ) : !data || !form ? (
        <TableSkeleton rows={6} cols={3} />
      ) : (
        <>
          {section === 'Business profile' && (
            <>
              <Card className="mb-4">
                <CardTitle title="Business profile" sub="Shown to customers in WhatsApp" />
                <div data-r="grid" className="grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <Input label="Your name" value={form.full_name ?? ''} onChange={(e) => set('full_name', e.target.value)} />
                  <Input
                    label="Business name"
                    value={form.business_name ?? ''}
                    onChange={(e) => set('business_name', e.target.value)}
                  />
                  <Input
                    label="Category"
                    value={form.business_category ?? ''}
                    onChange={(e) => set('business_category', e.target.value)}
                    placeholder="Hair cosmetics"
                  />
                  <Select label="Timezone" value={form.timezone ?? 'Europe/Madrid'} onChange={(e) => set('timezone', e.target.value)}>
                    {TIMEZONES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </Select>
                  <Select label="Currency" value={form.currency ?? 'EUR'} onChange={(e) => set('currency', e.target.value)}>
                    {['EUR', 'GBP', 'USD', 'MXN', 'BRL', 'AED', 'PKR'].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </div>
                <Textarea
                  label="About"
                  value={form.business_about ?? ''}
                  rows={2}
                  className="mt-3"
                  onChange={(e) => set('business_about', e.target.value)}
                />
              </Card>

              <Card>
                <CardTitle title="Automatic messages" sub="Sent inside the 24-hour window only" />
                <div className="mb-3">
                  <Toggle
                    checked={form.greeting_enabled ?? false}
                    onChange={(v) => set('greeting_enabled', v)}
                    label="Greeting on first contact"
                  />
                </div>
                {form.greeting_enabled && (
                  <Textarea
                    value={form.greeting_message ?? ''}
                    rows={2}
                    className="mb-4"
                    placeholder="¡Hola! 👋 Bienvenida. ¿En qué podemos ayudarte hoy?"
                    onChange={(e) => set('greeting_message', e.target.value)}
                  />
                )}

                <div className="mb-3">
                  <Toggle
                    checked={form.away_enabled ?? false}
                    onChange={(v) => set('away_enabled', v)}
                    label="Away message outside business hours"
                  />
                </div>
                {form.away_enabled && (
                  <Textarea
                    value={form.away_message ?? ''}
                    rows={2}
                    placeholder="Gracias por escribirnos 💚 Ahora estamos fuera de horario — te respondemos mañana a partir de las 9:00."
                    onChange={(e) => set('away_message', e.target.value)}
                  />
                )}

                <div className="mt-4">
                  <Input
                    label="Auto-close conversations after (hours)"
                    type="number"
                    value={String(form.auto_close_hours ?? 0)}
                    onChange={(e) => set('auto_close_hours', Number(e.target.value))}
                    hint="0 means never auto-close"
                  />
                </div>
              </Card>
            </>
          )}

          {section === 'Business hours' && (
            <Card>
              <CardTitle
                title="Business hours"
                sub={`Used by the away message and the "business hours only" chatbot switch · ${form.timezone ?? 'Europe/Madrid'}`}
              />
              {DAYS.map((day, i) => {
                const row = hours.find((h) => Number(h.day) === i) ?? { day: i, open: '09:00', close: '18:00', closed: true }
                const update = (patch: any) => {
                  const next = DAYS.map((_, j) => {
                    const existing = hours.find((h) => Number(h.day) === j) ?? {
                      day: j,
                      open: '09:00',
                      close: '18:00',
                      closed: true,
                    }
                    return j === i ? { ...existing, ...patch } : existing
                  })
                  set('business_hours', next)
                }

                return (
                  <div key={day} className="flex flex-wrap items-center gap-3 py-2" style={{ borderBottom: '1px solid var(--w-border)' }}>
                    <span className="w-24 text-[13px] font-medium">{day}</span>
                    <Toggle checked={!row.closed} onChange={(v) => update({ closed: !v })} />
                    {!row.closed && (
                      <>
                        <Time label={`${day}, open from`} value={row.open} onChange={(open) => update({ open })} />
                        <span style={{ color: 'var(--w-muted)' }}>to</span>
                        <Time label={`${day}, open until`} value={row.close} onChange={(close) => update({ close })} />
                      </>
                    )}
                    {row.closed && (
                      <span className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                        Closed
                      </span>
                    )}
                  </div>
                )
              })}
            </Card>
          )}

          {section === 'Team' && (
            <Card padding={0}>
              <div className="px-5 pb-1 pt-5">
                <CardTitle
                  title="Team"
                  sub="Agents you can assign conversations and deals to"
                  right={
                    <Button size="sm" variant="primary" onClick={() => setAgentModal(true)}>
                      <IconPlus size={12} /> Add agent
                    </Button>
                  }
                />
              </div>

              <div
                className="mx-5 mb-3 rounded-lg px-3 py-2 text-[12px] leading-relaxed"
                style={{ background: 'var(--w-infotint)', color: 'var(--w-info-text)' }}
              >
                Agents are assignment labels in this release — they route work and appear in reports, but they do
                not have their own logins yet. Separate seats with roles and permissions are the next step.
              </div>

              <Table>
                <thead>
                  <tr>
                    <Th>Agent</Th>
                    <Th>Role</Th>
                    <Th>Languages</Th>
                    <Th>Status</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {data.agents.map((a: any) => (
                    <tr key={a.id}>
                      <Td>
                        <span className="font-medium">{a.name}</span>
                        {a.email && (
                          <span className="block text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                            {a.email}
                          </span>
                        )}
                      </Td>
                      <Td>
                        <Pill tone={a.role === 'owner' ? 'green' : 'gray'}>{a.role}</Pill>
                      </Td>
                      <Td>{(a.languages ?? []).join(', ')}</Td>
                      <Td>
                        <Pill tone={a.status === 'online' ? 'green' : 'gray'}>{a.status}</Pill>
                      </Td>
                      <Td align="right">
                        {!a.is_self && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Remove ${a.name}`}
                            onClick={async () => {
                              if ((await ask({ title: `Remove ${a.name}?`, body: 'Their conversations become unassigned.', yes: 'Remove', danger: true })) === null) return
                              remove(`/api/agents?id=${a.id}`, 'Agent removed')
                            }}
                          >
                            <IconTrash size={13} />
                          </Button>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}

          {section === 'Quick replies' && (
            <Card padding={0}>
              <div className="px-5 pb-1 pt-5">
                <CardTitle
                  title="Quick replies"
                  sub='Type "/" in the message box to use one'
                  right={
                    <Button size="sm" variant="primary" onClick={() => setCannedModal({})}>
                      <IconPlus size={12} /> Add reply
                    </Button>
                  }
                />
              </div>
              {data.cannedReplies.length === 0 ? (
                <div className="px-5 pb-5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                  None yet. Add shortcuts like <b>/envio</b> or <b>/gracias</b> for the answers you repeat most.
                </div>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Shortcut</Th>
                      <Th>Message</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.cannedReplies.map((c: any) => (
                      <tr key={c.id} className="cursor-pointer" onClick={() => setCannedModal(c)}>
                        <Td style={{ fontFamily: "'JetBrains Mono', monospace", color: 'var(--w-green-text)', fontWeight: 600 }}>
                          /{c.shortcut}
                        </Td>
                        <Td style={{ color: 'var(--w-muted)' }}>{c.body}</Td>
                        <Td align="right">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Delete /${c.shortcut}`}
                            onClick={async (e) => {
                              e.stopPropagation()
                              if ((await ask({ title: `Delete /${c.shortcut}?`, body: c.body, yes: 'Delete', danger: true })) === null) return
                              remove(`/api/canned-replies?id=${c.id}`, 'Quick reply deleted')
                            }}
                          >
                            <IconTrash size={13} />
                          </Button>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          )}

          {section === 'Blocked numbers' && (
            <Card padding={0}>
              <div className="px-5 pb-1 pt-5">
                <CardTitle
                  title="Blocked numbers"
                  sub="Nothing they write or say on WhatsApp gets in: no chat, no alert, no AI and no voice credit used"
                />
                <form
                  className="mb-3 flex flex-wrap items-end gap-2.5"
                  onSubmit={async (e) => { e.preventDefault(); if (toBlock.trim() && (await block(toBlock, true))) { setToBlock(''); load() } }}
                >
                  <Input className="w-[240px]" label="Block a number" inputMode="tel" placeholder="+34 600 123 456" value={toBlock} onChange={(e) => setToBlock(e.target.value)} />
                  <Button disabled={!toBlock.trim()}>Block…</Button>
                </form>
              </div>
              {blocked.length === 0 ? (
                <div className="px-5 pb-5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                  Nobody is blocked. You can also block someone from their chat in the inbox.
                </div>
              ) : (
                <ul className="m-0 list-none p-0">
                  {blocked.map((s: any) => (
                    <li key={s.id} className="flex items-center gap-3 px-5 py-3" style={{ borderTop: '1px solid var(--w-border)' }}>
                      <div className="min-w-0 flex-1">
                        <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12.5 }}>{formatPhone(s.phone)}</div>
                        <div className="mt-0.5 text-[12px]" style={{ color: 'var(--w-muted)' }}>
                          Blocked on {shortDate(s.blocked_at)}
                          {s.blocked_count > 0 && ` · ${s.blocked_count} ${s.blocked_count === 1 ? 'message' : 'messages'} kept out`}
                          {s.blocked_by_meta && ' · WhatsApp stops them too'}
                        </div>
                      </div>
                      <Button size="sm" onClick={async () => { if (await block(s.phone, false)) load() }}>Unblock</Button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {section === 'People who said stop' && (
            <Card padding={0}>
              <div className="px-5 pb-1 pt-5">
                <CardTitle
                  title="People who said stop"
                  sub="They get no automatic message, no broadcast and no answer from the AI"
                />
              </div>
              {data.suppression.some((s: any) => s.re_opted_in_at) && (
                <div
                  className="mx-5 mb-3 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed"
                  style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
                >
                  <b>
                    {data.suppression.filter((s: any) => s.re_opted_in_at).length} re-consented after
                    STOP
                  </b>{' '}
                  — these people filled the popup again, but stay blocked until you remove them here
                  yourself. A number that once said STOP is the likeliest to block or report, which is
                  what sinks the WhatsApp quality rating — review before clearing.
                </div>
              )}
              {stops.length + data.emailStops.length === 0 ? (
                <div className="px-5 pb-5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                  Empty. Anyone who sends STOP, BAJA, PARAR or UNSUBSCRIBE lands here automatically.
                </div>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Phone or email</Th>
                      <Th>Why</Th>
                      <Th align="right">Since</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.emailStops.map((s: any) => (
                      <tr key={s.email}>
                        <Td>{s.email}</Td>
                        <Td>{EMAIL_WHY[s.reason] ?? s.reason}</Td>
                        <Td align="right" style={{ color: 'var(--w-muted)' }}>{relTime(s.created_at)}</Td>
                        <Td align="right">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Take ${s.email} off the list`}
                            onClick={async () => {
                              if ((await ask({
                                title: `Take ${s.email} off the list?`,
                                body: s.reason === 'bounce' ? 'Do this only if you know the address works now.' : 'Do this only if they told you that they want your messages again.',
                                yes: 'Take off the list', danger: true,
                              })) === null) return
                              remove(`/api/suppression?email=${encodeURIComponent(s.email)}`, 'Taken off the list')
                            }}
                          >
                            <IconTrash size={13} />
                          </Button>
                        </Td>
                      </tr>
                    ))}
                    {stops.map((s: any) => (
                      <tr key={s.id}>
                        <Td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>
                          {formatPhone(s.phone)}
                          {s.re_opted_in_at && (
                            <span
                              className="ml-2 rounded-full px-2 py-[2px] text-[10.5px] font-semibold"
                              style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
                            >
                              Re-consented {relTime(s.re_opted_in_at)}
                            </span>
                          )}
                        </Td>
                        <Td>{s.keyword ? `Wrote “${s.keyword}”` : s.reason === 'manual' ? 'Added by the team' : s.reason}</Td>
                        <Td align="right" style={{ color: 'var(--w-muted)' }}>
                          {relTime(s.created_at)}
                        </Td>
                        <Td align="right">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Take ${formatPhone(s.phone)} off the list`}
                            onClick={async () => {
                              if ((await ask({
                                title: `Take ${formatPhone(s.phone)} off the list?`,
                                body: 'Do this only if they told you that they want your messages again.',
                                yes: 'Take off the list', danger: true,
                              })) === null) return
                              remove(`/api/suppression?id=${s.id}`, 'Taken off the list')
                            }}
                          >
                            <IconTrash size={13} />
                          </Button>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          )}

          {section === 'Danger zone' && (
            <Card>
              <CardTitle
                title="Danger zone"
                sub="For starting over — e.g. connecting a new WhatsApp number"
              />
              <div className="mb-3 text-[13px] leading-relaxed">
                <b>Delete all messaging data.</b> Removes every contact, the whole inbox
                (conversations and messages), all B2B leads with their pipeline cards, all tags, synced
                templates, broadcasts with their delivery reports, CSV import history, COD confirmations and cart-recovery tracking.
              </div>
              <div className="mb-4 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed" style={{ background: 'var(--w-card2)' }}>
                <b>Kept:</b> Shopify data (orders, products, checkouts), workflows, automations, AI
                chatbot rules, segment and custom-field definitions, your credentials and settings —
                and the list of <b>people who said stop</b>: they stay on it, consent does
                not reset with a new number.
              </div>
              <Button variant="danger" onClick={() => setWipeOpen(true)}>
                Delete all messaging data…
              </Button>
            </Card>
          )}
        </>
      )}

      {wipeOpen && (
        <WipeModal
          onClose={() => setWipeOpen(false)}
          onDone={(summary) => {
            setWipeOpen(false)
            load()
            toast(summary)
          }}
        />
      )}

      {agentModal && (
        <AgentModal
          onClose={() => setAgentModal(false)}
          onSaved={() => {
            setAgentModal(false)
            load()
            toast('Agent added')
          }}
        />
      )}

      {cannedModal && (
        <CannedModal
          reply={cannedModal}
          onClose={() => setCannedModal(null)}
          onSaved={() => {
            setCannedModal(null)
            load()
            toast('Quick reply saved')
          }}
        />
      )}
    </Page>
  )
}

function Time({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="cursor-pointer rounded-lg border px-2 py-1 text-[13px]"
      style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}
    >
      {[...new Set([...TIMES, value])].sort().map((t) => <option key={t}>{t}</option>)}
    </select>
  )
}

/**
 * The double-check the wipe demands: an explicit acknowledgement AND typing
 * DELETE. The server refuses without the typed word too, so a stray click
 * can never take the data with it.
 */
function WipeModal({ onClose, onDone }: { onClose: () => void; onDone: (summary: string) => void }) {
  const [ack, setAck] = useState(false)
  const [confirmWord, setConfirmWord] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const armed = ack && confirmWord.trim().toUpperCase() === 'DELETE'

  async function run() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/settings/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: confirmWord }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error ?? 'Delete failed')
        return
      }
      const total = Object.values(json.removed as Record<string, number>).reduce((a, b) => a + b, 0)
      onDone(`Done — ${total.toLocaleString('en-GB')} records removed. Fresh start.`)
    } catch {
      setError('Network error — nothing may have been removed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title="Delete all messaging data"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!armed} onClick={run}>
            Delete everything
          </Button>
        </>
      }
    >
      <div
        className="mb-3 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed"
        style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}
      >
        <b>This cannot be undone.</b> Contacts, the whole inbox, tags, templates, broadcasts and
        their reports, import history, COD confirmations and recovery tracking — all gone.
      </div>
      <div className="mb-3 text-[12.5px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
        Shopify data, workflows, automations, chatbot rules, segment definitions, your settings and the
        list of people who said stop are kept.
      </div>

      <label className="mb-3 flex items-start gap-3">
        <input
          type="checkbox"
          checked={ack}
          onChange={(e) => setAck(e.target.checked)}
          className="mt-0.5 h-4 w-4 cursor-pointer"
          style={{ accentColor: '#DC2626' }}
        />
        <span className="text-[12.5px] leading-relaxed">
          I understand this permanently deletes all messaging data and cannot be undone.
        </span>
      </label>

      <Input
        label='Type "DELETE" to confirm'
        value={confirmWord}
        onChange={(e) => setConfirmWord(e.target.value)}
        placeholder="DELETE"
      />

      {error && (
        <div
          className="mt-3 rounded-lg px-3 py-2 text-[12.5px]"
          style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}
        >
          {error}
        </div>
      )}
    </Modal>
  )
}

function AgentModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', role: 'agent', languages: 'es' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          languages: form.languages.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error)
        return
      }
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add agent"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save} disabled={!form.name.trim()}>
            Add agent
          </Button>
        </>
      }
    >
      <div data-r="grid" className="grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Input label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Input label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Select label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
          <option value="admin">Admin</option>
          <option value="agent">Agent</option>
          <option value="viewer">Viewer</option>
        </Select>
        <Input
          label="Languages"
          value={form.languages}
          onChange={(e) => setForm({ ...form, languages: e.target.value })}
          placeholder="es, en"
        />
      </div>
      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}

function CannedModal({ reply, onClose, onSaved }: { reply: any; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ shortcut: reply.shortcut ?? '', body: reply.body ?? '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/canned-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, id: reply.id }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error)
        return
      }
      onSaved()
    } catch {
      setError('Not saved: no connection. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={reply.id ? 'Edit quick reply' : 'New quick reply'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save} disabled={!form.shortcut.trim() || !form.body.trim()}>
            Save
          </Button>
        </>
      }
    >
      <Input
        label="Shortcut"
        value={form.shortcut}
        onChange={(e) => setForm({ ...form, shortcut: e.target.value.replace(/^\//, '') })}
        placeholder="envio"
        hint="You type /envio in the message box to use it"
        className="mb-3"
      />
      <Textarea
        label="Message"
        value={form.body}
        rows={3}
        onChange={(e) => setForm({ ...form, body: e.target.value })}
        placeholder="Enviamos en 24-48h a toda España. Envío gratis desde 50 €."
      />
      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}
