'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { Check } from '@/lib/checks'
import { META_PERMISSIONS } from '@/lib/meta/permissions'
import { Button, Card, CardTitle, Input, Pill, Select, Skeleton, shortDate, useAsk } from '@/components/ui'
import { CheckList, CopyField, Guide, Step, useCall } from './parts'

type Kind = 'number' | 'page' | 'dataset'
const WORDS: Record<Kind, { label: string; hint: string }> = {
  number: { label: 'WhatsApp number', hint: 'Nothing is registered or moved. Other software keeps receiving messages too.' },
  page: { label: 'Facebook Page of the lead forms', hint: 'New leads of this Page are then sent here.' },
  dataset: { label: 'Dataset for lead quality', hint: 'Tells Meta which leads were real businesses.' },
}
const OTHER = 'other'

export function MetaCard({ checks, testing, onChanged, onTest }: { checks: Check[] | null; testing: boolean; onChanged: () => void; onTest: () => void }) {
  const ask = useAsk()
  const { busy, call, toast } = useCall()
  const [data, setData] = useState<any>(null)
  const [keys, setKeys] = useState({ app_id: '', app_secret: '', token: '' })
  const [notes, setNotes] = useState<Array<{ ok: boolean; text: string }>>([])
  const [assets, setAssets] = useState<any>(null)
  const [pick, setPick] = useState<Record<Kind, string>>({ number: '', page: '', dataset: '' })
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')

  const load = useCallback(async () => {
    const res = await fetch('/api/meta/connect', { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setData(await res.json())
    else setData((now: any) => now ?? { failed: true })
  }, [])
  useEffect(() => {
    load()
  }, [load])

  if (!data) return <Card><Skeleton h={90} /></Card>
  if (data.failed) return <Card><CardTitle title="Meta" sub="This part could not be loaded" right={<Button onClick={() => { setData(null); load() }}>Try again</Button>} /></Card>

  const { app, number, callback } = data
  const changed = () => {
    load()
    onChanged()
    onTest()
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const r = await call('keys', '/api/meta/connect', { method: 'POST', body: keys })
    if (!r) return
    setData(r)
    setKeys({ app_id: '', app_secret: '', token: '' })
    setNotes([
      { ok: true, text: r.app.expires_at ? `The token is good until ${shortDate(r.app.expires_at)}.` : 'The token is good and never ends.' },
      ...(r.missing.length ? [{ ok: false, text: `Missing permissions: ${r.missing.join(', ')}.` }] : []),
      ...r.notes,
    ])
    onChanged()
    onTest()
    find()
  }

  async function find() {
    const r = await call('find', '/api/meta/assets')
    if (!r) return
    setAssets(r)
  }

  async function use(kind: Kind) {
    const other = pick[kind] === OTHER
    const id = other ? typed[kind] : pick[kind]
    const waba_id = other ? typed.waba : assets?.numbers.find((n: any) => n.id === id)?.waba_id
    let r = await call(kind, '/api/meta/assets', { method: 'POST', body: { kind, id, waba_id } })
    if (!r) return
    if (r.elsewhere) {
      const here = await ask({ title: 'Send new leads here instead?', body: `The Meta app now sends them to ${r.elsewhere}. That system then stops getting them. Without the change they arrive here within 15 minutes.`, yes: 'Send them here' })
      if (here !== null) r = (await call(kind, '/api/meta/assets', { method: 'POST', body: { kind, id, replace: true } })) ?? r
    }
    setNotes([{ ok: true, text: `${r.name} is connected.` }, ...r.notes.map((text: string) => ({ ok: true, text }))])
    setPick({ ...pick, [kind]: '' })
    changed()
  }

  async function register() {
    const typedBack = await ask({
      title: `Register ${number.name} here?`,
      body: 'Other software that sends from this number stops working at once. Do this only when nothing else needs the number.',
      yes: 'Register', danger: true, field: { label: 'Type the number to confirm' },
    })
    if (typedBack === null) return
    const r = await call('register', '/api/meta/register', { method: 'POST', body: { pin, confirm: typedBack } })
    setPin('')
    if (r) {
      toast(`${r.number} is registered`)
      changed()
    }
  }

  const list: Record<Kind, any[]> = { number: assets?.numbers ?? [], page: assets?.pages ?? [], dataset: assets?.datasets ?? [] }

  return (
    <Card>
      <CardTitle
        title="Meta" sub={number ? `WhatsApp ${number.name}` : 'WhatsApp, lead forms and lead quality with one app and one token'}
        right={<Pill tone={number?.status === 'connected' ? 'green' : number?.status === 'error' ? 'red' : 'gray'}>{number?.status === 'connected' ? 'Connected' : number?.status === 'error' ? 'Problem' : 'Not connected'}</Pill>}
      />
      {checks && <CheckList checks={checks} />}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Button loading={testing} onClick={onTest}>Test Meta</Button>
        {number?.connected && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault()
              const r = await call('message', '/api/whatsapp/test', { method: 'POST', body: { phone } })
              if (r) toast('Test message sent')
            }}
          >
            <Input aria-label="Your own WhatsApp number for a test message" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Your own number, +34…" type="tel" />
            <Button type="submit" loading={busy === 'message'} disabled={!phone.trim()}>Send test message</Button>
          </form>
        )}
      </div>

      <Guide title={app.has_token ? 'Change the token, the number or the Page' : 'Set up, step by step'} open={!app.has_token}>
        <Step n={1} title="Prepare the app at Meta">
          <p className="m-0">developers.facebook.com, an app inside Don Cabello’s business portfolio. Under Use cases it needs WhatsApp, the lead ads and Pages use case, and the Marketing API, with these permissions:</p>
          <CopyField label="Permissions" value={Object.keys(META_PERMISSIONS).join(', ')} />
          <p className="m-0">Then Business settings &gt; System users: choose one, press Assign assets and give it the app, the Page, the WhatsApp account and the dataset. Press Generate token, choose the app, “Never” as end date, and tick the permissions above.</p>
        </Step>
        <Step n={2} title="Paste the app and the token">
          <form className="flex flex-col gap-3" onSubmit={save}>
            <Input label="App ID" inputMode="numeric" autoComplete="off" value={keys.app_id} onChange={(e) => setKeys({ ...keys, app_id: e.target.value })} placeholder={app.app_id ?? ''} />
            <Input label="App secret" type="password" autoComplete="off" value={keys.app_secret} onChange={(e) => setKeys({ ...keys, app_secret: e.target.value })} placeholder={app.secret === 'saved' ? 'Saved. Paste a new one to replace it' : app.secret === 'server' ? 'From the server settings. Paste one to replace it' : ''} />
            <Input label="System User token" type="password" autoComplete="off" value={keys.token} onChange={(e) => setKeys({ ...keys, token: e.target.value })} placeholder={app.has_token ? 'Saved. Paste a new one to replace it' : 'EAA…'} hint="Saved encrypted and never shown again. What already runs keeps its old token until the new one has worked." />
            <div><Button type="submit" variant="primary" loading={busy === 'keys'} disabled={!Object.values(keys).some((v) => v.trim())}>Save and check</Button></div>
          </form>
        </Step>
        {notes.length > 0 && (
          <ul role="status" className="m-0 flex list-none flex-col gap-1 rounded-lg px-3 py-2.5 text-[12.5px]" style={{ background: 'var(--w-canvas)' }}>
            {notes.map((n) => <li key={n.text} style={n.ok ? undefined : { color: 'var(--w-error-text)' }}>{n.text}</li>)}
          </ul>
        )}
        <Step n={3} title="Choose what to use">
          <div><Button loading={busy === 'find'} disabled={!app.has_token} onClick={find}>{assets ? 'Look again' : 'Find my accounts'}</Button></div>
          {(Object.keys(WORDS) as Kind[]).map((kind) => {
            const now = data[kind]
            const other = pick[kind] === OTHER
            const ready = other ? !!typed[kind]?.trim() && (kind !== 'number' || !!typed.waba?.trim()) : !!pick[kind]
            return (
              <div key={kind} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-end gap-2">
                  <Select className="min-w-[240px] flex-1" label={WORDS[kind].label} value={pick[kind]} disabled={!app.has_token} onChange={(e) => setPick({ ...pick, [kind]: e.target.value })}>
                    <option value="">{now ? `Now: ${now.name}` : assets && !list[kind].length ? 'None found. Type the ID' : 'Choose'}</option>
                    {list[kind].map((a) => <option key={a.id} value={a.id}>{a.name === a.id ? a.id : `${a.name} (${a.id})`}</option>)}
                    <option value={OTHER}>Type the ID myself</option>
                  </Select>
                  <Button disabled={!ready} loading={busy === kind} onClick={() => use(kind)}>Use this</Button>
                </div>
                {other && (
                  <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
                    <Input label={kind === 'number' ? 'Phone number ID' : kind === 'page' ? 'Page ID' : 'Dataset ID'} inputMode="numeric" value={typed[kind] ?? ''} onChange={(e) => setTyped({ ...typed, [kind]: e.target.value })} />
                    {kind === 'number' && <Input label="WhatsApp account ID" inputMode="numeric" value={typed.waba ?? ''} onChange={(e) => setTyped({ ...typed, waba: e.target.value })} />}
                  </div>
                )}
                <div className="text-[12px]" style={{ color: 'var(--w-muted)' }}>{WORDS[kind].hint}</div>
              </div>
            )
          })}
          <p className="m-0 text-[12px]" style={{ color: 'var(--w-muted)' }}>Receiving leads and sending lead quality have their own switches in <Link href="/leads?tab=setup" style={{ color: 'var(--w-green-text)' }}>Leads &gt; Setup</Link>.</p>
        </Step>
        <Step n={4} title="Set the address for WhatsApp messages by hand">
          <p className="m-0">Meta lets only a person do this one. In the app: Use cases &gt; WhatsApp &gt; Customize &gt; Production setup &gt; Configure webhooks. Paste both, press Verify and save, and switch on the field <b>messages</b>.</p>
          <CopyField label="Callback URL" value={callback.url} missing="First set NEXT_PUBLIC_SITE_URL in Vercel" />
          <CopyField label="Verify token" value={callback.verify_token} missing="Appears after step 2" />
        </Step>
        {number?.connected && (
          <details>
            <summary className="min-h-10 cursor-pointer py-2 text-[13px] font-semibold">Register the number (only if the test says it is not registered)</summary>
            <div className="flex flex-col gap-3 pt-1 text-[13px] leading-relaxed">
              <p className="m-0">This ends the connection of any other software with {number.name}. It never happens by itself. The PIN is the two-step PIN of the number. It goes to Meta and is not saved.</p>
              <div className="flex flex-wrap items-end gap-2">
                <Input label="Two-step PIN, 6 digits" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} />
                <Button variant="danger" loading={busy === 'register'} disabled={!/^\d{6}$/.test(pin)} onClick={register}>Register the number</Button>
              </div>
            </div>
          </details>
        )}
      </Guide>
    </Card>
  )
}
