'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { MESSAGES, templateTitle } from '@/lib/b2b/facts'
import { Button, Card, CardTitle, ErrorState, Input, Pill, Select, Table, TableSkeleton, Td, Th, Toggle, dateTime, num, useToast, type PillTone } from '@/components/ui'

const TEMPLATE_TONE: Record<string, PillTone> = { APPROVED: 'green', PENDING: 'amber', REJECTED: 'red', PAUSED: 'red' }
const TEMPLATE_LABEL: Record<string, string> = { APPROVED: 'Approved', PENDING: 'In review', REJECTED: 'Rejected', PAUSED: 'Paused', DRAFT: 'Draft', MISSING: 'Not created' }
const mb = (bytes: number) => `${Math.round(bytes / 1048576)} MB`

type Fields = Record<string, string>
const fieldsOf = (c: any): Fields => ({
  page_id: c.page_id ?? '', dataset_id: c.dataset_id ?? '', price_list_id: c.price_list_id ?? '', alert_phone: c.alert_phone ?? '',
  retention_days: String(c.retention_days), page_access_token: '', capi_access_token: '', email_address: c.email_address ?? '',
  email_from_name: c.email_from_name ?? '', email_api_key: '', email_webhook_secret: '',
})

export function SetupTab() {
  const toast = useToast()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  /** What is in the fields, and what was last saved of it. */
  const [{ form, base }, setFields] = useState<{ form: Fields; base: Fields }>({ form: {}, base: {} })
  const [check, setCheck] = useState<any>(null)
  const [mail, setMail] = useState<any>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  /** Fields somebody is still typing in stay as they are; only what was saved or not touched is filled again. */
  const show = useCallback((json: any, saved: string[] = []) => {
    setData(json)
    const next = fieldsOf(json.config)
    setFields(({ form, base }) => ({
      base: next,
      form: Object.fromEntries(Object.keys(next).map((k) => [k, saved.includes(k) || form[k] === base[k] ? next[k] : form[k]])),
    }))
  }, [])

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/b2b/config', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      show(json)
    } catch (e: any) {
      setError(e.message || 'Could not load the setup')
    }
  }, [show])

  useEffect(() => {
    load()
  }, [load])

  async function request(url: string, method: string, body: any, key: string): Promise<any | null> {
    setBusy(key)
    try {
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
      const json = await res.json()
      if (!res.ok) {
        toast(json.error ?? 'That did not work', 'red')
        return null
      }
      return json
    } catch {
      toast('Network error', 'red')
      return null
    } finally {
      setBusy('')
    }
  }

  async function save(patch: any, key: string) {
    const json = await request('/api/b2b/config', 'PATCH', patch, key)
    if (json) {
      show(json, Object.keys(patch))
      toast(json.warning ?? 'Saved')
    }
  }

  if (error) return <ErrorState error={error} onRetry={load} />
  if (!data) return <TableSkeleton rows={6} cols={3} />

  const c = data.config
  const field = (k: string) => ({ value: form[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement>) => setFields((f) => ({ ...f, form: { ...f.form, [k]: e.target.value } })) })
  /** `need` says what is missing before it can be switched on. Switching off always works. */
  const toggle = (k: string, label: string, sub: string, need?: string | false) => (
    <Toggle checked={!!c[k]} disabled={!!busy || (!c[k] && !!need)} onChange={(v) => save({ [k]: v }, k)} label={label} sub={(!c[k] && need) || sub} />
  )
  /** Saves these fields. Only there to press when one of them has changed. */
  const saveButton = (key: string, ...keys: string[]) => {
    const changed = keys.some((k) => form[k] !== base[k])
    return (
      <span className="flex items-center gap-2">
        <Button variant={changed ? 'primary' : 'secondary'} disabled={!changed} loading={busy === key} onClick={() => save(Object.fromEntries(keys.map((k) => [k, k === 'retention_days' ? Number(form[k]) : form[k]])), key)}>Save</Button>
        {changed && <Pill tone="amber">Not saved yet</Pill>}
      </span>
    )
  }
  const statusOf = (name: string | null) => data.templates.find((t: any) => t.name === name)?.status
  const approved = data.templates.filter((t: any) => t.status === 'APPROVED').length
  const hasEmail = !!c.has_email_key && !!c.email_address
  const steps: Array<[string, string, boolean, string]> = [
    ['meta', 'Meta lead form', !!c.page_name, 'Add the Page ID and its token'],
    ['templates', 'WhatsApp templates', approved === data.templates.length, `${approved} of ${data.templates.length} approved`],
    ['email', 'Email', hasEmail && !!c.email_enabled, hasEmail ? 'Switched off' : 'Add the Resend key'],
    ['ai', 'AI agent', !!data.ai.key, 'Add the Claude key in Vercel'],
    ['shopify', 'Shopify', !!data.shopify.connected && !!data.products.count, data.shopify.connected ? 'Copy the wholesale prices' : 'Not connected'],
    ['quality', 'Lead quality back to Meta', !!c.capi_enabled, 'Add the dataset, then switch it on'],
    ['cleanup', 'Cleanup and storage', !!c.storage_report, 'Starts with the first nightly run'],
  ]
  const done = steps.filter(([, , ok]) => ok).length

  return (
    <div className="flex max-w-[900px] flex-col gap-3.5">
      <Card>
        <CardTitle title={`${done} of ${steps.length} parts ready`} sub="Press one to go to it" />
        <div className="grid gap-x-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
          {steps.map(([id, label, ok, missing], i) => (
            <a key={id} href={`#setup-${id}`} className="flex min-h-10 items-center gap-2 py-1.5 text-[13px] no-underline" style={{ color: 'var(--w-text)' }}>
              <span aria-hidden className="w-4 text-center font-bold" style={{ color: ok ? 'var(--w-green-text)' : 'var(--w-amber-text)' }}>{ok ? '✓' : '•'}</span>
              <span className="min-w-0 flex-1">
                <b>{i + 1}. {label}</b>
                <span className="block text-[12px]" style={{ color: 'var(--w-muted)' }}>{ok ? 'Ready' : missing}</span>
              </span>
            </a>
          ))}
        </div>
      </Card>

      {(data.stats.whatsapp.total > 0 || data.stats.email.total > 0) && <FlowStats stats={data.stats} />}

      <Part id="meta">
        <CardTitle title="1. Meta lead form" sub="New leads arrive within seconds, with a check every 15 minutes for any that were missed" right={c.page_name ? <Pill tone="green">{c.page_name}</Pill> : <Pill>Not connected</Pill>} />
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
          <Input label="Facebook Page ID" {...field('page_id')} />
          <Input label="Page access token" type="password" autoComplete="off" placeholder={c.has_page_token ? 'Saved — paste a new one to replace it' : ''} {...field('page_access_token')} />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {saveButton('page', 'page_id', 'page_access_token')}
          <Button disabled={!c.page_id || !c.has_page_token} loading={busy === 'test'} onClick={async () => { const r = await request('/api/b2b/config', 'POST', null, 'test'); if (r) { setCheck(r); load() } }}>Test and connect the Page</Button>
        </div>
        {check && (
          <div className="mt-3 rounded-lg px-3 py-2.5 text-[12.5px]" style={{ background: 'var(--w-canvas)' }}>
            {check.page}: {check.forms.length ? check.forms.map((f: any) => f.name).join(', ') : 'no forms yet'}.
            {check.subscribed ? ' New leads will be sent here.' : ` Meta did not accept the live connection (${check.warning}). Leads still arrive with the 15-minute check.`}
          </div>
        )}
        {c.last_error && <div className="mt-3 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>Last problem: {c.last_error}</div>}
        <div className="mt-3 text-[12px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
          For the app dashboard in Meta: callback URL <Code>{data.webhook_url}</Code>{c.verify_token && <> and verify token <Code>{c.verify_token}</Code></>}, object <Code>Page</Code>, field <Code>leadgen</Code>.
        </div>
        <div className="mt-4 flex flex-col gap-3 border-t pt-4" style={{ borderColor: 'var(--w-border)' }}>
          {toggle('intake_enabled', 'Receive leads', 'Save new leads from this Page', !c.page_name && 'First connect the Page above')}
          {toggle('first_message_enabled', 'Send the first message by itself', 'Within a minute of the form. Off: it waits in the lead for you to press Send', statusOf(MESSAGES.M1.template) !== 'APPROVED' && 'Meta has to approve the welcome template first')}
          {toggle('followups_enabled', 'Send the follow-ups by themselves', 'Reminders after 24 hours and 3 days, kit and first-order messages, 09:00 to 20:00', !approved && 'Meta has to approve the templates first')}
        </div>
      </Part>

      <Part id="templates">
        <CardTitle
          title="2. WhatsApp templates" sub={`${approved} of ${data.templates.length} approved. Without approval a message cannot open a chat.`}
          right={data.templates.some((t: any) => t.status === 'MISSING') ? <Button loading={busy === 'templates'} onClick={async () => { const r = await request('/api/b2b/templates', 'POST', null, 'templates'); if (r) { toast(`${r.created} drafts created`); load() } }}>Create the drafts</Button> : <Link href="/templates" className="text-[12.5px] font-semibold no-underline" style={{ color: 'var(--w-green-text)' }}>Open templates ›</Link>}
        />
        <div className="grid gap-x-6 gap-y-1.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
          {data.templates.map((t: any) => (
            <div key={t.name} className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="min-w-0" title={t.name}>{templateTitle(t.name)}</span><Pill tone={TEMPLATE_TONE[t.status] ?? 'gray'}>{TEMPLATE_LABEL[t.status] ?? t.status}</Pill>
            </div>
          ))}
        </div>
      </Part>

      <Part id="email">
        <CardTitle
          title="3. Email" sub="Goes out through Resend. Every email, sent or received, is in the Email inbox"
          right={!c.has_email_key || !c.email_address ? <Pill>Not connected</Pill> : c.email_enabled ? <Pill tone="green">On</Pill> : <Pill tone="amber">Off</Pill>}
        />
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
          <Input label="Sender address" type="email" placeholder="ventas@b2b.doncabellopro.com" {...field('email_address')} />
          <Input label="Sender name" placeholder="Don Cabello" {...field('email_from_name')} />
          <Input label="Resend API key" type="password" autoComplete="off" placeholder={c.has_email_key ? 'Saved — paste a new one to replace it' : 're_…'} {...field('email_api_key')} hint="Full access: a send-only key cannot read the answers" />
          <Input label="Resend signing secret" type="password" autoComplete="off" placeholder={c.has_email_secret ? 'Saved — paste a new one to replace it' : 'whsec_…'} {...field('email_webhook_secret')} />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {saveButton('email', 'email_address', 'email_from_name', 'email_api_key', 'email_webhook_secret')}
          <Button disabled={!c.email_address || !c.has_email_key} loading={busy === 'mailtest'} onClick={async () => setMail(await request('/api/b2b/email', 'POST', null, 'mailtest'))}>Check the domain</Button>
        </div>
        {mail && (
          <div className="mt-3 flex flex-col gap-1 rounded-lg px-3 py-2.5 text-[12.5px]" style={{ background: 'var(--w-canvas)' }}>
            <span>{mail.verified ? `${mail.domain} can send.` : `${mail.domain} cannot send yet (${mail.status}). Add the DNS records Resend shows for it.`}</span>
            <span>{mail.receiving ? 'Answers can come in.' : 'Receiving is off for this domain in Resend, so answers would be lost.'}</span>
            {!mail.has_secret && <span>The signing secret is missing, so delivery news and answers are refused.</span>}
          </div>
        )}
        <div className="mt-3 text-[12px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
          In Resend, add a webhook for all email events with this address: <Code>{data.email_webhook_url}</Code>
        </div>
        <div className="mt-4 flex flex-col gap-3 border-t pt-4" style={{ borderColor: 'var(--w-border)' }}>
          {toggle('email_enabled', 'Use email', 'The team reads and writes from the Email inbox', !hasEmail && 'First save the sender address and the Resend key above')}
          {toggle('email_fallback_enabled', 'Send by email when WhatsApp fails', 'The same message, once. Leads without a valid phone number get the whole flow by email', !c.email_enabled && 'First switch on “Use email”')}
        </div>
      </Part>

      <Part id="ai">
        <CardTitle title="4. AI agent" sub={`Model: ${data.ai.model}`} right={data.ai.key ? <Pill tone="green">Key added</Pill> : <Pill tone="amber">Key missing</Pill>} />
        <div className="text-[13px]">
          {data.ai.key ? <>Switch it on and choose how much it may do in <Link href="/chatbot" style={{ color: 'var(--w-green-text)' }}>AI Chatbot</Link>.</> : <>Add <Code>ANTHROPIC_API_KEY</Code> in Vercel and redeploy. The agent cannot start without it.</>}
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-2.5">
          <Input className="w-[260px]" label="WhatsApp number for alerts" placeholder="+34 600 123 456" {...field('alert_phone')} hint="Alerts always appear in the bell too" />
          <span className="mb-5">{saveButton('phone', 'alert_phone')}</span>
        </div>
      </Part>

      <Part id="shopify">
        <CardTitle title="5. Shopify" sub="Verified businesses become customers. Prices are copied for the agent every night." right={data.shopify.connected ? <Pill tone="green">Connected</Pill> : <Pill tone="amber">Not connected</Pill>} />
        <div className="flex flex-col gap-3">
          {toggle('company_request_enabled', 'Request a company account for every lead', 'Created from the lead’s details without permission to order. You approve it in Shopify', !data.shopify.connected && 'First connect Shopify in Integrations')}
          {toggle('shopify_sync_enabled', 'Save verified leads as customers', 'Tags b2b and the type of business. Never marks them as subscribed to marketing', !data.shopify.connected && 'First connect Shopify in Integrations')}
          <Toggle
            checked={data.shopify.consumer_import} disabled={!!busy} label="Import consumer orders, carts and products"
            sub="Off for a B2B-only app. Order confirmations and cart reminders stop as well"
            onChange={async (v) => { if (await request('/api/settings/shopify', 'PATCH', { consumer_import_enabled: v }, 'consumer')) { toast('Saved'); load() } }}
          />
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-2.5">
          <Input className="min-w-[280px] flex-1" label="Wholesale price list ID" placeholder="gid://shopify/PriceList/…" {...field('price_list_id')} hint={data.products.count ? `Prices for ${num(data.products.count)} ${data.products.count === 1 ? 'product' : 'products'}, copied ${dateTime(data.products.synced_at)}` : 'No prices yet, so the agent will not quote any'} />
          <span className="mb-5 flex flex-wrap items-center gap-2">
            {saveButton('list', 'price_list_id')}
            <Button disabled={!c.price_list_id} loading={busy === 'prices'} onClick={async () => { const r = await request('/api/b2b/prices', 'POST', null, 'prices'); if (r) { toast(`${r.count} prices copied`); load() } }}>Copy prices now</Button>
          </span>
        </div>
      </Part>

      <Part id="quality">
        <CardTitle title="6. Lead quality back to Meta" sub="Tells Meta which leads were real businesses, so it finds more like them" />
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
          <Input label="Dataset ID" {...field('dataset_id')} />
          <Input label="Dataset access token" type="password" autoComplete="off" placeholder={c.has_capi_token ? 'Saved — paste a new one to replace it' : ''} {...field('capi_access_token')} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {saveButton('capi', 'dataset_id', 'capi_access_token')}
          {toggle('capi_enabled', 'Send stage changes to Meta', 'Each stage once per lead', !(c.dataset_id && c.has_capi_token) && 'First save the dataset and its token')}
        </div>
      </Part>

      <Part id="cleanup">
        <CardTitle title="7. Cleanup and storage" sub="Runs every night" />
        {c.storage_report ? (
          <div className="mb-3 text-[13px]">Database {mb(c.storage_report.db_bytes)} of 500 MB ({c.storage_report.db_pct}%) · files {mb(c.storage_report.file_bytes)} of 1 GB ({c.storage_report.file_pct}%)</div>
        ) : <div className="mb-3 text-[13px]" style={{ color: 'var(--w-muted)' }}>The first nightly run has not happened yet.</div>}
        <div className="flex flex-wrap items-end gap-2.5">
          <Select className="w-[260px]" label="What it does" value={c.retention_mode} disabled={!!busy} onChange={(e) => (e.target.value === 'delete' ? setConfirmDelete(true) : save({ retention_mode: e.target.value }, 'retention'))}>
            <option value="report">Count only, delete nothing</option>
            <option value="delete">Delete old data</option>
            <option value="off">Off</option>
          </Select>
          <Input className="w-[150px]" label="Keep data for (days)" type="number" min={30} {...field('retention_days')} />
          {saveButton('days', 'retention_days')}
        </div>
        {confirmDelete && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2.5 text-[13px]" style={{ background: 'var(--w-errortint)' }}>
            <span className="min-w-0 flex-1">From tonight, old chats, photos and rejected leads are deleted for good. This cannot be undone.</span>
            <Button variant="danger" loading={busy === 'retention'} onClick={async () => { await save({ retention_mode: 'delete' }, 'retention'); setConfirmDelete(false) }}>Start deleting</Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </div>
        )}
        {c.retention_report && <Report r={c.retention_report} />}
        <div className="mt-3 text-[12px] leading-relaxed" style={{ color: 'var(--w-muted)' }}>
          Never deleted: open leads, chats active in the last 30 days, the STOP list, proof of consent, Meta lead IDs, and verified clients not yet in Shopify.
        </div>
      </Part>
    </div>
  )
}

/** One card of the setup, with a name the list at the top can jump to. */
function Part({ id, children }: { id: string; children: React.ReactNode }) {
  return <div id={`setup-${id}`} className="scroll-mt-3"><Card>{children}</Card></div>
}

function FlowStats({ stats }: { stats: any }) {
  const share = (n: number, total: number) => (total ? ` (${Math.round((n / total) * 100)}%)` : '')
  return (
    <Card>
      <CardTitle title="Flow messages, last 7 days" />
      <Table minWidth={460}>
        <thead>
          <tr><Th>Channel</Th><Th align="right">Sent</Th><Th align="right">Delivered</Th><Th align="right">Read</Th><Th align="right">Not delivered</Th></tr>
        </thead>
        <tbody>
          {([['WhatsApp', stats.whatsapp], ['Email', stats.email]] as const).map(([name, s]) => (
            <tr key={name}>
              <Td>{name}</Td>
              <Td align="right">{num(s.total)}</Td>
              <Td align="right">{num(s.delivered)}{share(s.delivered, s.total)}</Td>
              <Td align="right">{num(s.read)}{share(s.read, s.total)}</Td>
              <Td align="right">{num(s.failed)}{share(s.failed, s.total)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  )
}

function Report({ r }: { r: any }) {
  const verb = r.mode === 'delete' ? 'Deleted' : 'Would delete'
  const logs = r.logs ? (r.logs.shopifyWebhookRows ?? 0) + (r.logs.whatsappWebhookRows ?? 0) + (r.logs.popupEvents ?? 0) : null
  return (
    <div className="mt-3 rounded-lg px-3 py-2.5 text-[13px] leading-relaxed" style={{ background: 'var(--w-canvas)' }}>
      <b>{verb}</b> on {dateTime(r.at)}: {num(r.files.count)} files ({mb(r.files.bytes)}), {num(r.junk_leads.count)} closed leads with {num(r.junk_leads.messages)} messages, {num(r.old_messages.messages)} old messages from {num(r.old_messages.clients)} clients
      {logs != null && <>, {num(logs)} log rows</>}.
      {r.waiting.not_in_shopify > 0 && <> Kept because they are not in Shopify yet: {num(r.waiting.not_in_shopify)}.</>}
      {r.waiting.active_chat > 0 && <> Kept because the chat is active: {num(r.waiting.active_chat)}.</>}
    </div>
  )
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="break-all rounded px-1 py-px text-[11.5px]" style={{ background: 'var(--w-canvas)', fontFamily: "'JetBrains Mono', monospace" }}>{children}</code>
}
