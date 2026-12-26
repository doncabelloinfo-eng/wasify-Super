'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import {
  Button, Card, CardTitle, EmptyState, ErrorState, Input, Modal, Page, PageHeader, Pill, Select,
  Table, TableSkeleton, Td, Th, ToastProvider, relTime, useAsk, useToast,
} from '@/components/ui'
import { IconTrash } from '@/components/icons'
import { MetaCard } from '@/components/connect/MetaCard'
import { ShopifyCard } from '@/components/connect/ShopifyCard'
import type { Check } from '@/lib/checks'
import { formatPhone } from '@/lib/phone'

export default function IntegrationsPage() {
  return (
    <ToastProvider>
      <Suspense fallback={null}>
        <IntegrationsScreen />
      </Suspense>
    </ToastProvider>
  )
}

function IntegrationsScreen() {
  const toast = useToast()
  const ask = useAsk()
  const params = useSearchParams()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [keyOpen, setKeyOpen] = useState(false)
  const [checks, setChecks] = useState<{ shopify: Check[] | null; meta: Check[] | null }>({ shopify: null, meta: null })
  const [testing, setTesting] = useState({ shopify: false, meta: false })
  const [oauthError, setOauthError] = useState('')
  const [recoveryTestOpen, setRecoveryTestOpen] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/integrations', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** Asks Shopify and Meta about every part, now. */
  const test = useCallback(async (which: 'shopify' | 'meta') => {
    setTesting((t) => ({ ...t, [which]: true }))
    let result: Check[]
    try {
      const res = await fetch(`/api/${which}/check`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      result = json.checks
    } catch (e: any) {
      result = [{ key: 'test', label: 'The test did not run', state: 'problem', detail: e?.message || 'No connection', fix: 'Try again.' }]
    }
    setChecks((c) => ({ ...c, [which]: result }))
    setTesting((t) => ({ ...t, [which]: false }))
  }, [])

  // Surface the OAuth round-trip result. Success is a toast; a failure is a
  // banner that stays put — these messages name the variable to fix and are
  // far too long to read before a toast fades.
  useEffect(() => {
    if (params.get('shopify') === 'connected') {
      toast('Shopify connected')
      test('shopify')
    }
    setOauthError(params.get('shopify_error') ?? '')
  }, [params, toast, test])

  async function disconnectShopify() {
    if ((await ask({ title: 'Disconnect Shopify?', body: 'New orders and customers no longer arrive here. What is already saved stays.', yes: 'Disconnect', danger: true })) === null) return
    const res = await fetch('/api/shopify/disconnect', { method: 'POST' }).catch(() => null)
    if (res?.ok) toast('Shopify disconnected')
    else toast('Could not disconnect. Try again.', 'red')
    load()
  }

  async function revokeKey(id: string) {
    if ((await ask({ title: 'Switch this key off?', body: 'Everything that uses it stops working at once.', yes: 'Switch off', danger: true })) === null) return
    const res = await fetch(`/api/api-keys?id=${id}`, { method: 'DELETE' }).catch(() => null)
    if (res?.ok) toast('Key switched off')
    else toast('Could not delete it. Try again.', 'red')
    load()
  }

  const sh = data?.shopify
  const siteUrl = data?.siteUrl || (typeof window !== 'undefined' ? window.location.origin : '')

  return (
    <Page>
      <PageHeader
        title="Integrations" subtitle="Shopify, WhatsApp and Meta leads"
        actions={<Button variant="primary" loading={testing.shopify || testing.meta} onClick={() => { test('shopify'); test('meta') }}>Test everything</Button>}
      />

      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      {oauthError && (
        <div
          className="mb-4 rounded-[10px] border px-3 py-2.5 text-[12.5px] leading-relaxed"
          style={{ background: 'var(--w-errortint)', borderColor: 'var(--w-error)', color: 'var(--w-error-text)' }}
        >
          <b>Shopify connection failed.</b> {oauthError}
        </div>
      )}

      {data?.siteUrlError && (
        <div
          className="mb-4 rounded-[10px] border px-3 py-2.5 text-[12.5px] leading-relaxed"
          style={{ background: 'var(--w-ambertint)', borderColor: 'var(--w-amber)', color: 'var(--w-amber-text)' }}
        >
          <b>Fix this before connecting Shopify.</b> {data.siteUrlError}
        </div>
      )}

      {!data ? (
        <TableSkeleton rows={6} cols={4} />
      ) : (
        <>
          <div className="mb-5 grid items-start gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))' }}>
            <MetaCard checks={checks.meta} testing={testing.meta} onChanged={load} onTest={() => test('meta')} />
            <ShopifyCard
              key={sh?.store_domain ?? 'none'} shop={sh} app={data.shopifyApp} checks={checks.shopify} testing={testing.shopify}
              onChanged={load} onTest={() => test('shopify')} onDisconnect={disconnectShopify} onTestReminder={() => setRecoveryTestOpen(true)}
            />
          </div>

          {/* COD + recovery config live here */}
          <FeatureConfig config={sh} templates={data.approvedTemplates} onSaved={load} />

          {/* webhook health */}
          <Card padding={0} className="mb-5">
            <div className="px-5 pb-1 pt-5">
              <CardTitle
                title="Webhook deliveries"
                sub="Every inbound call from Meta and Shopify, newest first"
                right={
                  <span className="text-[11.5px]" style={{ color: 'var(--w-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                    {siteUrl}/api/whatsapp/webhook
                  </span>
                }
              />
            </div>
            {data.events.length === 0 ? (
              <div className="px-5 pb-5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                No deliveries yet. Once a customer messages your number or an order comes in, they appear here.
              </div>
            ) : (
              <Table minWidth={640}>
                <thead>
                  <tr>
                    <Th>Source</Th>
                    <Th>Event</Th>
                    <Th>Status</Th>
                    <Th align="right">Duration</Th>
                    <Th align="right">When</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.slice(0, 30).map((e: any) => (
                    <tr key={`${e.source}-${e.id}`}>
                      <Td>{e.source}</Td>
                      <Td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{e.topic}</Td>
                      <Td>
                        <Pill
                          tone={e.status === 'processed' ? 'green' : e.status === 'failed' ? 'red' : 'gray'}
                          title={e.error ?? undefined}
                        >
                          {e.status}
                        </Pill>
                      </Td>
                      <Td align="right" style={{ color: 'var(--w-muted)' }}>
                        {e.duration_ms ? `${e.duration_ms}ms` : '—'}
                      </Td>
                      <Td align="right" style={{ color: 'var(--w-muted)', fontSize: 12 }}>
                        {relTime(e.created_at)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          {/* API keys */}
          <Card padding={0}>
            <div className="px-5 pb-1 pt-5">
              <CardTitle
                title="API keys"
                sub="Shown once at creation — only a hash is stored"
                right={
                  <Button size="sm" variant="primary" onClick={() => setKeyOpen(true)}>
                    Generate key
                  </Button>
                }
              />
            </div>
            {data.apiKeys.length === 0 ? (
              <div className="px-5 pb-5 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                No keys yet.
              </div>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Name</Th>
                    <Th>Key</Th>
                    <Th>Scopes</Th>
                    <Th align="right">Last used</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {data.apiKeys.map((k: any) => (
                    <tr key={k.id} style={{ opacity: k.revoked_at ? 0.5 : 1 }}>
                      <Td className="font-medium">{k.name}</Td>
                      <Td style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12 }}>{k.key_prefix}…</Td>
                      <Td>{(k.scopes ?? []).join(', ')}</Td>
                      <Td align="right" style={{ color: 'var(--w-muted)' }}>
                        {k.last_used_at ? relTime(k.last_used_at) : 'never'}
                      </Td>
                      <Td align="right">
                        {k.revoked_at ? (
                          <Pill tone="gray">revoked</Pill>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => revokeKey(k.id)}>
                            <IconTrash size={13} />
                          </Button>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}

      {recoveryTestOpen && <RecoveryTestModal onClose={() => setRecoveryTestOpen(false)} />}

      {keyOpen && (
        <ApiKeyModal
          onClose={() => setKeyOpen(false)}
          onCreated={() => {
            load()
          }}
        />
      )}
    </Page>
  )
}

/**
 * Fire one cart reminder at a real abandoned checkout, now.
 *
 * The alternative is abandoning a cart yourself and waiting 45 minutes to find
 * out the template is wrong. This sends exactly what the timer sends, without
 * advancing the sequence — so testing does not consume a reminder the customer
 * should still get.
 */
function RecoveryTestModal({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState('')
  const [stage, setStage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<any>(null)

  useEffect(() => {
    fetch('/api/recovery/test', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => (j.error ? setError(j.error) : setData(j)))
      .catch((e) => setError(e.message))
  }, [])

  const checkouts: any[] = data?.checkouts ?? []
  const chosen = checkouts.find((c) => c.id === picked)

  async function send() {
    setBusy(true)
    setResult(null)
    try {
      const res = await fetch('/api/recovery/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ checkout_id: picked, stage }),
      })
      const json = await res.json()
      setResult(res.ok ? json : { ok: false, error: json.error })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Test cart recovery"
      width={640}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!chosen || !!chosen.blocked}
            onClick={send}
          >
            Send reminder {stage} now
          </Button>
        </>
      }
    >
      <div
        className="mb-3 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed"
        style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
      >
        This sends a <b>real WhatsApp message to a real customer</b> — same template, cart link and
        discount the timer would use. It does not advance the sequence, so the customer still receives
        their scheduled reminders.
      </div>

      {error && (
        <div className="mb-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}

      {!data ? (
        <TableSkeleton rows={4} cols={3} />
      ) : checkouts.length === 0 ? (
        <EmptyState
          title="No checkouts yet"
          body="Abandon a cart in your store — leave checkout after entering a phone number — and it appears here within seconds."
        />
      ) : (
        <>
          <div className="mb-1.5 text-[12.5px] font-medium">Recent abandoned checkouts</div>
          <div className="max-h-64 overflow-y-auto rounded-lg border" style={{ borderColor: 'var(--w-border)' }}>
            {checkouts.map((c) => {
              const on = c.id === picked
              return (
                <button
                  key={c.id}
                  onClick={() => !c.blocked && setPicked(c.id)}
                  disabled={!!c.blocked}
                  className="flex w-full items-start gap-2 border-b px-3 py-2 text-left last:border-b-0"
                  style={{
                    borderColor: 'var(--w-border)',
                    background: on ? 'var(--w-greentint)' : 'transparent',
                    cursor: c.blocked ? 'not-allowed' : 'pointer',
                    opacity: c.blocked ? 0.55 : 1,
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold">{c.name || 'Unnamed customer'}</span>
                    <span className="block text-[11.5px]" style={{ color: 'var(--w-muted)', fontFamily: "'JetBrains Mono', monospace" }}>
                      {c.phone ? formatPhone(c.phone) : 'no phone'}
                    </span>
                    <span className="block text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
                      {c.items ?? 0} item(s) · {c.total ?? 0} {c.currency ?? ''} · {relTime(c.createdAt)}
                      {c.remindersSent > 0 && ` · ${c.remindersSent} reminder(s) already sent`}
                    </span>
                    {c.blocked && (
                      <span className="mt-0.5 block text-[11.5px]" style={{ color: 'var(--w-error-text)' }}>
                        {c.blocked}
                      </span>
                    )}
                    {!c.blocked && !c.hasCartLink && (
                      <span className="mt-0.5 block text-[11.5px]" style={{ color: 'var(--w-amber-text)' }}>
                        No cart link on this checkout — the button will be sent without one.
                      </span>
                    )}
                    {c.lastError && (
                      <span className="mt-0.5 block text-[11.5px]" style={{ color: 'var(--w-error-text)' }}>
                        Last error: {c.lastError}
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="mt-3 text-[12.5px] font-medium">Which reminder to send</div>
          <div className="mt-1.5 flex gap-1.5">
            {[1, 2, 3].map((n) => (
              <button
                key={n}
                onClick={() => setStage(n)}
                className="cursor-pointer rounded-full border px-3 py-[5px] text-[12.5px] font-medium"
                style={{
                  background: stage === n ? 'var(--w-green)' : 'var(--w-card)',
                  color: stage === n ? '#fff' : 'var(--w-muted)',
                  borderColor: stage === n ? 'var(--w-green)' : 'var(--w-border)',
                }}
              >
                Reminder {n}
              </button>
            ))}
          </div>
          <div className="mt-1.5 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
            Each reminder has its own template, variables and discount — test all three.
          </div>

          {result && (
            <div
              className="mt-3 rounded-lg px-3 py-2.5 text-[12.5px] leading-relaxed"
              style={{
                background: result.ok ? 'var(--w-greentint)' : 'var(--w-errortint)',
                color: result.ok ? 'var(--w-green-text)' : 'var(--w-error-text)',
              }}
            >
              {result.ok ? (
                <>
                  <b>Sent.</b> Reminder {result.stage} went to {formatPhone(result.phone)}.
                  {result.discountCode && ` Discount code: ${result.discountCode}.`} Check the phone — and
                  the Inbox, where the message is mirrored into the thread.
                </>
              ) : (
                <>
                  <b>Not sent.</b> {result.error}
                </>
              )}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

function ApiKeyModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)

  async function create() {
    setBusy(true)
    try {
      const res = await fetch('/api/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes: ['read'] }),
      })
      const json = await res.json()
      if (res.ok) {
        setSecret(json.secret)
        onCreated()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Generate API key"
      footer={
        secret ? (
          <Button variant="primary" onClick={onClose}>
            I&apos;ve saved it
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={create} disabled={!name.trim()}>
              Generate
            </Button>
          </>
        )
      }
    >
      {secret ? (
        <>
          <div className="mb-2 text-[12.5px] font-semibold">Copy this key now — it is never shown again.</div>
          <div
            className="break-all rounded-lg p-3 text-[12.5px]"
            style={{ background: 'var(--w-card2)', fontFamily: "'JetBrains Mono', monospace" }}
          >
            {secret}
          </div>
        </>
      ) : (
        <Input
          label="Key name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Reporting script"
          hint="Only a SHA-256 hash is stored, so we can never show it to you again."
        />
      )}
    </Modal>
  )
}

/* ------------------------------------------------------------------ */
/* COD + cart recovery configuration                                   */
/* ------------------------------------------------------------------ */

function FeatureConfig({
  config,
  templates,
  onSaved,
}: {
  config: any
  templates: Array<{ name: string; language: string }>
  onSaved: () => void
}) {
  const toast = useToast()
  const [open, setOpen] = useState<'cod' | 'recovery' | 'orderconf' | 'bis' | null>(null)

  if (!config?.has_token) return null

  return (
    <>
      <div className="mb-5 grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        <Card>
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[14.5px] font-semibold">COD order confirmation</div>
              <div className="mt-1 text-[12px]" style={{ color: 'var(--w-muted)' }}>
                Ask cash-on-delivery customers to confirm before you ship, with reminders and a no-reply
                cancellation.
              </div>
            </div>
            <Pill tone={config.cod_enabled ? 'green' : 'gray'}>{config.cod_enabled ? 'On' : 'Off'}</Pill>
          </div>
          <div className="mt-3">
            <Button size="sm" variant="primary" onClick={() => setOpen('cod')}>
              Configure
            </Button>
          </div>
        </Card>

        <Card>
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[14.5px] font-semibold">Abandoned cart recovery</div>
              <div className="mt-1 text-[12px]" style={{ color: 'var(--w-muted)' }}>
                Up to three timed reminders with an optional single-use discount, stopped the moment the
                customer pays.
              </div>
            </div>
            <Pill tone={config.recovery_enabled ? 'green' : 'gray'}>
              {config.recovery_enabled ? 'On' : 'Off'}
            </Pill>
          </div>
          <div className="mt-3">
            <Button size="sm" variant="primary" onClick={() => setOpen('recovery')}>
              Configure
            </Button>
          </div>
        </Card>

        <Card>
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[14.5px] font-semibold">Order confirmation (Shopify Flow)</div>
              <div className="mt-1 text-[12px]" style={{ color: 'var(--w-muted)' }}>
                A WhatsApp confirmation with a track-your-order button, sent by a Shopify Flow calling
                this app on every new order.
              </div>
            </div>
            <Pill tone={config.orderconf_enabled ? 'green' : 'gray'}>
              {config.orderconf_enabled ? 'On' : 'Off'}
            </Pill>
          </div>
          <div className="mt-3">
            <Button size="sm" variant="primary" onClick={() => setOpen('orderconf')}>
              Configure
            </Button>
          </div>
        </Card>

        <Card>
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[14.5px] font-semibold">Back in stock alerts</div>
              <div className="mt-1 text-[12px]" style={{ color: 'var(--w-muted)' }}>
                Customers sign up on sold-out variants; a restock reported by Shopify Flow messages them
                FIFO, capped at three per unit.
              </div>
            </div>
            <Pill tone={config.bis_enabled ? 'green' : 'gray'}>{config.bis_enabled ? 'On' : 'Off'}</Pill>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" onClick={() => setOpen('bis')}>
              Configure
            </Button>
            <a href="/stock-alerts">
              <Button size="sm">View requests</Button>
            </a>
          </div>
        </Card>
      </div>

      {open && (
        <FeatureModal
          kind={open}
          config={config}
          templates={templates}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null)
            onSaved()
            toast('Settings saved')
          }}
        />
      )}
    </>
  )
}

const ORDER_VARS = [
  { key: 'first_name', label: 'First name' },
  { key: 'full_name', label: 'Full name' },
  { key: 'order_number', label: 'Order number' },
  { key: 'total', label: 'Order total' },
  { key: 'currency', label: 'Currency' },
  { key: 'items_count', label: 'Item count' },
  { key: 'shipping_city', label: 'Shipping city' },
  { key: 'static', label: 'Fixed text' },
]

const CART_VARS = [
  { key: 'first_name', label: 'First name' },
  { key: 'full_name', label: 'Full name' },
  { key: 'cart_total', label: 'Cart total' },
  { key: 'currency', label: 'Currency' },
  { key: 'items_count', label: 'Item count' },
  { key: 'discount_code', label: 'Discount code' },
  { key: 'static', label: 'Fixed text' },
]

function FeatureModal({
  kind,
  config,
  templates,
  onClose,
  onSaved,
}: {
  kind: 'cod' | 'recovery' | 'orderconf' | 'bis'
  config: any
  templates: Array<{ name: string; language: string }>
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<any>({ ...config })
  const [discounts, setDiscounts] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** Reminders whose optional second-language picker has been revealed. */
  const [secondLang, setSecondLang] = useState<Set<number>>(new Set())

  useEffect(() => {
    if (kind === 'recovery') {
      fetch('/api/catalog')
        .then((r) => r.json())
        .then((j) => setDiscounts(j.discounts ?? []))
    }
  }, [kind])

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/settings/shopify', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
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

  const TemplateSelect = ({ field, label }: { field: string; label: string }) => (
    <Select label={label} value={form[field] ?? ''} onChange={(e) => set(field, e.target.value || null)}>
      <option value="">— none —</option>
      {templates.map((t) => (
        <option key={`${t.name}-${t.language}`} value={t.name}>
          {t.name} ({t.language})
        </option>
      ))}
    </Select>
  )

  const VarMap = ({ field, vars }: { field: string; vars: typeof ORDER_VARS }) => {
    const list: any[] = form[field] ?? []
    return (
      <div className="mt-1.5">
        {list.map((entry, i) => (
          <div key={i} className="mb-1 flex items-center gap-1.5">
            <span
              className="rounded px-1.5 py-0.5 text-[11px] font-bold"
              style={{ background: 'var(--w-card2)', fontFamily: "'JetBrains Mono', monospace" }}
            >
              {`{{${i + 1}}}`}
            </span>
            <select
              value={entry.source ?? 'static'}
              onChange={(e) => {
                const next = [...list]
                next[i] = { ...entry, source: e.target.value }
                set(field, next)
              }}
              className="min-w-0 flex-1 cursor-pointer rounded-lg border px-2 py-1 text-[12px]"
              style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
            >
              {vars.map((v) => (
                <option key={v.key} value={v.key}>
                  {v.label}
                </option>
              ))}
            </select>
            {entry.source === 'static' && (
              <input
                value={entry.value ?? ''}
                onChange={(e) => {
                  const next = [...list]
                  next[i] = { ...entry, value: e.target.value }
                  set(field, next)
                }}
                className="min-w-0 flex-1 rounded-lg border px-2 py-1 text-[12px] outline-none"
                style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
              />
            )}
            <button
              onClick={() => set(field, list.filter((_, j) => j !== i))}
              className="cursor-pointer border-0 bg-transparent p-1"
              style={{ color: 'var(--w-muted)' }}
            >
              ×
            </button>
          </div>
        ))}
        <Button size="sm" onClick={() => set(field, [...list, { source: 'first_name' }])}>
          + Variable
        </Button>
      </div>
    )
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={kind === 'cod' ? 'COD order confirmation' : kind === 'orderconf' ? 'Order confirmation (Shopify Flow)' : kind === 'bis' ? 'Back in stock alerts' : 'Abandoned cart recovery'}
      width={680}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save settings
          </Button>
        </>
      }
    >
      {kind === 'bis' ? (
        <>
          <label className="mb-4 flex items-center gap-3">
            <input
              type="checkbox"
              checked={form.bis_enabled ?? false}
              onChange={(e) => set('bis_enabled', e.target.checked)}
              className="h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[13px] font-medium">Enable back-in-stock messages</span>
          </label>

          <div className="mb-3 text-[12.5px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
            Signups keep collecting even while this is off — only sending is gated.
          </div>

          <TemplateSelect field="bis_template_en" label="Template" />
          <div className="mt-1.5 text-[12px]" style={{ color: 'var(--w-muted)' }}>
            Every subscriber gets this template, whatever their language.
          </div>

          <label className="mt-4 flex items-start gap-3">
            <input
              type="checkbox"
              checked={form.bis_track_clicks ?? true}
              onChange={(e) => set('bis_track_clicks', e.target.checked)}
              className="mt-0.5 h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[12.5px] leading-relaxed">
              <b>Track button clicks.</b> The customer lands on the product page either way — this only
              decides whether the tap passes through an invisible redirect that records it. Off means the
              &ldquo;Opened link&rdquo; column on Stock alerts stays empty.
            </span>
          </label>

          <div
            className="mt-3 rounded-lg px-3 py-2 text-[12px] leading-relaxed"
            style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
          >
            The template needs <b>two body variables</b> ({'{{1}}'} name, {'{{2}}'} product) and a{' '}
            <b>Dynamic URL button</b> whose base matches this choice:
            <code className="mt-1 block" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5 }}>
              {(form.bis_track_clicks ?? true)
                ? `${typeof window !== 'undefined' ? window.location.origin : ''}/s/{{1}}`
                : 'https://YOUR-STORE-DOMAIN.com/{{1}}'}
            </code>
            After Meta approves them, run <b>Templates → Sync from Meta</b> or they will not appear here.
          </div>
        </>
      ) : kind === 'orderconf' ? (
        <>
          <label className="mb-4 flex items-center gap-3">
            <input
              type="checkbox"
              checked={form.orderconf_enabled ?? false}
              onChange={(e) => set('orderconf_enabled', e.target.checked)}
              className="h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[13px] font-medium">Enable order confirmation</span>
          </label>

          <TemplateSelect field="orderconf_template" label="Template" />
          <div className="mt-1.5 text-[12px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
            The template must have <b>three body variables</b> — {'{{1}}'} first name, {'{{2}}'} order
            number, {'{{3}}'} total — and a <b>Dynamic URL button</b>.
          </div>

          <label className="mt-4 flex items-start gap-3">
            <input
              type="checkbox"
              checked={form.orderconf_track_clicks ?? true}
              onChange={(e) => set('orderconf_track_clicks', e.target.checked)}
              className="mt-0.5 h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[12.5px] leading-relaxed">
              <b>Track button clicks.</b> The customer still lands on your store&apos;s order page either
              way — this only decides whether the tap passes through an invisible redirect that records
              it, so Analytics can show how many customers opened their tracking link.
            </span>
          </label>

          <div
            className="mt-3 rounded-lg px-3 py-2 text-[12px] leading-relaxed"
            style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
          >
            The button&apos;s <b>base URL in the Meta template</b> must match this choice:
            <code
              className="mt-1 block"
              style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5 }}
            >
              {(form.orderconf_track_clicks ?? true)
                ? `${typeof window !== 'undefined' ? window.location.origin : ''}/o/{{1}}`
                : 'https://YOUR-STORE-DOMAIN.com/{{1}}'}
            </code>
            {(form.orderconf_track_clicks ?? true)
              ? 'With tracking on, the code in the button only resolves on this app.'
              : 'With tracking off, the order-status path is passed straight to your store — this app never appears in the customer’s path.'}
          </div>

          <div
            className="mt-4 rounded-[10px] border p-3 text-[12px] leading-relaxed"
            style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)' }}
          >
            <div className="mb-1 font-semibold">Shopify Flow setup</div>
            In Shopify admin: <b>Flow → Create workflow → Order created → Send HTTP request</b>
            <div className="mt-2">
              URL:{' '}
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5 }}>
                {typeof window !== 'undefined' ? window.location.origin : ''}/api/flow/order-confirmation
              </code>
            </div>
            <div className="mt-1">
              Header:{' '}
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5 }}>
                Authorization: Bearer &lt;FLOW_SECRET&gt;
              </code>{' '}
              — the same value you set in Vercel.
            </div>
            <div className="mt-1">
              Body: JSON with{' '}
              <code style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11.5 }}>
                order_id, order_name, first_name, phone, total, currency, status_url, shop, country_code
              </code>
            </div>
          </div>
        </>
      ) : kind === 'cod' ? (
        <>
          <label className="mb-4 flex items-center gap-3">
            <input
              type="checkbox"
              checked={form.cod_enabled ?? false}
              onChange={(e) => set('cod_enabled', e.target.checked)}
              className="h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[13px] font-medium">Enable COD confirmation</span>
          </label>

          <TemplateSelect field="cod_confirm_template" label="Confirmation template (sent immediately)" />
          <VarMap field="cod_confirm_var_map" vars={ORDER_VARS} />

          <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Input
              label="Reminder 1 after (hours)"
              type="number"
              value={String(form.cod_reminder1_hours ?? 24)}
              onChange={(e) => set('cod_reminder1_hours', Number(e.target.value))}
            />
            <Input
              label="Reminder 2 after (hours)"
              type="number"
              value={String(form.cod_reminder2_hours ?? 48)}
              onChange={(e) => set('cod_reminder2_hours', Number(e.target.value))}
            />
          </div>

          <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <TemplateSelect field="cod_reminder1_template" label="Reminder 1 template" />
            <TemplateSelect field="cod_reminder2_template" label="Reminder 2 template" />
          </div>

          <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Input
              label="Cancel with no reply after (hours)"
              type="number"
              value={String(form.cod_no_reply_hours ?? 72)}
              onChange={(e) => set('cod_no_reply_hours', Number(e.target.value))}
            />
            <TemplateSelect field="cod_no_reply_template" label="No-reply template" />
          </div>

          <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Input
              label='"Yes" keywords'
              value={(form.cod_yes_keywords ?? []).join(', ')}
              onChange={(e) => set('cod_yes_keywords', e.target.value.split(',').map((s: string) => s.trim()).filter(Boolean))}
            />
            <Input
              label='"No" keywords'
              value={(form.cod_no_keywords ?? []).join(', ')}
              onChange={(e) => set('cod_no_keywords', e.target.value.split(',').map((s: string) => s.trim()).filter(Boolean))}
            />
          </div>

          <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            <Input label="Pending tag" value={form.cod_tag_pending ?? ''} onChange={(e) => set('cod_tag_pending', e.target.value)} />
            <Input label="Confirmed tag" value={form.cod_tag_confirmed ?? ''} onChange={(e) => set('cod_tag_confirmed', e.target.value)} />
            <Input label="Cancelled tag" value={form.cod_tag_cancelled ?? ''} onChange={(e) => set('cod_tag_cancelled', e.target.value)} />
          </div>

          <div className="mt-3 text-[11.5px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
            Only live <b>orders/create</b> webhooks start a confirmation — importing historical orders never
            messages anyone. Matching ignores accents and case, so &quot;Sí&quot; and &quot;si&quot; both work.
          </div>
        </>
      ) : (
        <>
          <label className="mb-4 flex items-center gap-3">
            <input
              type="checkbox"
              checked={form.recovery_enabled ?? false}
              onChange={(e) => set('recovery_enabled', e.target.checked)}
              className="h-4 w-4 cursor-pointer"
              style={{ accentColor: '#16A34A' }}
            />
            <span className="text-[13px] font-medium">Enable cart recovery</span>
          </label>

          <div className="mb-4 grid gap-3" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
            <Input
              label="1st after (min)"
              type="number"
              value={String(form.recovery_delay1_minutes ?? 45)}
              onChange={(e) => set('recovery_delay1_minutes', Number(e.target.value))}
            />
            <Input
              label="2nd after (min)"
              type="number"
              value={String(form.recovery_delay2_minutes ?? 1440)}
              onChange={(e) => set('recovery_delay2_minutes', Number(e.target.value))}
            />
            <Input
              label="3rd after (min)"
              type="number"
              value={String(form.recovery_delay3_minutes ?? 2880)}
              onChange={(e) => set('recovery_delay3_minutes', Number(e.target.value))}
            />
            <Input
              label="Cooldown (days)"
              type="number"
              value={String(form.recovery_cooldown_days ?? 7)}
              onChange={(e) => set('recovery_cooldown_days', Number(e.target.value))}
              hint="Skip repeat chasing"
            />
            <Input
              label="Max cart age (hours)"
              type="number"
              value={String(form.recovery_max_age_hours ?? 24)}
              onChange={(e) => set('recovery_max_age_hours', Number(e.target.value))}
              hint="Older carts are never messaged"
            />
          </div>

          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="mb-3 rounded-[10px] border p-3"
              style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)' }}
            >
              <div className="mb-2 text-[12.5px] font-semibold">Reminder {n}</div>

              {/* One template is the normal case. The second language stays
                  available for stores that need it, but does not clutter the
                  form until it is asked for. */}
              <TemplateSelect field={`recovery_r${n}_template_en`} label="Template" />

              {form[`recovery_r${n}_template_es`] || secondLang.has(n) ? (
                <div className="mt-2.5">
                  <TemplateSelect
                    field={`recovery_r${n}_template_es`}
                    label="Spanish template (used when the customer's locale is Spanish)"
                  />
                </div>
              ) : (
                <button
                  onClick={() => setSecondLang((p) => new Set(p).add(n))}
                  className="mt-1.5 cursor-pointer text-[12px] font-medium"
                  style={{ color: 'var(--w-green-text)', background: 'none', border: 0, padding: 0 }}
                >
                  + Add a Spanish version
                </button>
              )}
              <VarMap field={`recovery_r${n}_var_map`} vars={CART_VARS} />
              <div className="mt-2">
                <Select
                  label="Attach a discount (optional)"
                  value={form[`recovery_r${n}_discount_id`] ?? ''}
                  onChange={(e) => set(`recovery_r${n}_discount_id`, e.target.value || null)}
                >
                  <option value="">— no discount —</option>
                  {discounts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          ))}

          <Input
            label="STOP keywords"
            value={(form.recovery_stop_keywords ?? []).join(', ')}
            onChange={(e) =>
              set('recovery_stop_keywords', e.target.value.split(',').map((s: string) => s.trim()).filter(Boolean))
            }
            hint="Sending any of these opts the customer out of marketing. COD confirmations are unaffected."
          />

          <div
            className="mt-3 rounded-lg px-3 py-2 text-[11.5px] leading-relaxed"
            style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}
          >
            The template&apos;s URL button must be a <b>Dynamic URL</b> whose base is
            <code style={{ fontFamily: "'JetBrains Mono', monospace" }}> https://{config.store_domain}/{'{{1}}'}</code> —
            The app sends only the path and query of the cart link as the value. The checkout is re-read
            immediately before every send, so a customer who has already paid is never messaged.
          </div>
        </>
      )}

      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}
