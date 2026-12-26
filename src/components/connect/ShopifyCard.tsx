'use client'

import { useState } from 'react'
import type { Check } from '@/lib/checks'
import { Button, Card, CardTitle, Input, Pill, relTime } from '@/components/ui'
import { CheckList, CopyField, Guide, Step, useCall } from './parts'

export function ShopifyCard({ shop, app, checks, testing, onChanged, onTest, onDisconnect, onTestReminder }: {
  shop: any
  app: any
  checks: Check[] | null
  testing: boolean
  onChanged: () => void
  onTest: () => void
  onDisconnect: () => void
  onTestReminder: () => void
}) {
  const { busy, call, toast } = useCall()
  const [keys, setKeys] = useState({ client_id: '', client_secret: '' })
  const [address, setAddress] = useState<string>(shop?.store_domain ?? '')
  const connected = shop?.connection_status === 'connected'
  const mine = shop?.consumer_import_enabled !== false

  async function run(key: string, url: string, done: (r: any) => [string, boolean]) {
    const r = await call(key, url, { method: 'POST' })
    if (!r) return
    const [text, good] = done(r)
    toast(text, good ? 'green' : 'red')
    onChanged()
    onTest()
  }

  return (
    <Card>
      <CardTitle
        title="Shopify" sub={shop?.store_name ? `${shop.store_name} · ${shop.store_domain}` : (shop?.store_domain ?? 'Customers, companies, prices and orders')}
        right={<Pill tone={connected ? 'green' : shop?.connection_status === 'error' ? 'red' : 'gray'}>{connected ? 'Connected' : shop?.connection_status === 'error' ? 'Problem' : 'Not connected'}</Pill>}
      />
      {shop?.connection_error && !checks && (
        <div className="mb-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>{shop.connection_error}</div>
      )}
      {checks && <CheckList checks={checks} />}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button loading={testing} onClick={onTest}>Test Shopify</Button>
        {connected && (
          <>
            <Button loading={busy === 'products'} onClick={() => run('products', '/api/shopify/products', (r) => [r.errors.length ? r.errors.join(' · ') : `${r.products} products saved${r.partial ? '. Press again for the rest' : ''}`, !r.errors.length])}>Get products</Button>
            <Button loading={busy === 'news'} onClick={() => run('news', '/api/shopify/webhooks', (r) => [r.failed.length ? `${r.registered.length} switched on, ${r.failed.length} refused by Shopify` : `All ${r.registered.length} switched on`, !r.failed.length])}>Switch on news</Button>
            {mine && (
              <>
                <Button loading={busy === 'sync'} onClick={() => run('sync', '/api/shopify/sync', (r) => [r.errors?.length ? r.errors.join(' · ') : `${r.orders} orders, ${r.checkouts} carts and ${r.products} products saved${r.partial ? '. Press again for the rest' : ''}`, !r.errors?.length])}>Get orders and carts</Button>
                <Button onClick={onTestReminder}>Test cart reminder</Button>
              </>
            )}
            <Button variant="ghost" onClick={onDisconnect}>Disconnect</Button>
          </>
        )}
      </div>
      {connected && <div className="mt-2 text-[12px]" style={{ color: 'var(--w-muted)' }}>Orders last fetched: {shop.last_sync_at ? relTime(shop.last_sync_at) : 'never'}</div>}

      <Guide title={connected ? 'Set up again or change the app' : 'Set up, step by step'} open={!connected}>
        <Step n={1} title="Copy these into your app at Shopify">
          <p className="m-0">Dev Dashboard, in your Partner organization: open the app (or press Create app), then Versions &gt; Create version. Paste the three values, choose webhook version {app.api_version}, leave “Embed app in Shopify admin” off, and press Release.</p>
          <CopyField label="App URL" value={app.app_url} missing="First set NEXT_PUBLIC_SITE_URL in Vercel" />
          <CopyField label="Allowed redirection URL" value={app.redirect_url} missing="First set NEXT_PUBLIC_SITE_URL in Vercel" />
          <CopyField label="Scopes" value={app.scopes} />
        </Step>
        <Step n={2} title="Paste the keys of the app">
          <p className="m-0">Dev Dashboard &gt; your app &gt; Settings &gt; Credentials. The secret is saved encrypted and is never shown again.</p>
          <form
            className="flex flex-col gap-3"
            onSubmit={async (e) => {
              e.preventDefault()
              if (!(await call('keys', '/api/shopify/app', { method: 'POST', body: keys }))) return
              setKeys({ client_id: '', client_secret: '' })
              toast('Saved. Now press Connect.')
              onChanged()
            }}
          >
            <Input label="Client ID" autoComplete="off" value={keys.client_id} onChange={(e) => setKeys({ ...keys, client_id: e.target.value })} placeholder={app.client_id ?? ''} />
            <Input label="Client secret" type="password" autoComplete="off" value={keys.client_secret} onChange={(e) => setKeys({ ...keys, client_secret: e.target.value })} placeholder={app.source ? 'Saved. Paste a new one to replace it' : ''} />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" loading={busy === 'keys'} disabled={!keys.client_id.trim() || !keys.client_secret.trim()}>Save keys</Button>
              {app.waiting && (
                <>
                  <Pill tone="amber">Waiting for Connect</Pill>
                  <Button type="button" variant="ghost" loading={busy === 'forget'} onClick={async () => { if (await call('forget', '/api/shopify/app', { method: 'DELETE' })) onChanged() }}>Forget these keys</Button>
                </>
              )}
              {app.source === 'env' && <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>Now used: the keys from the server settings.</span>}
            </div>
          </form>
        </Step>
        <Step n={3} title="Connect the store">
          <p className="m-0">New app: Dev Dashboard &gt; your app &gt; Distribution &gt; Custom distribution, type the store and open the install link. It brings you back here by itself. If the app is already installed, press Connect.</p>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); window.location.assign(`/api/shopify/connect?shop=${encodeURIComponent(address.trim())}`) }}>
            <Input className="min-w-[220px] flex-1" label="Store address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="my-store.myshopify.com" autoCapitalize="none" />
            <Button type="submit" variant="primary" disabled={!address.trim() || !app.client_id}>Connect</Button>
          </form>
        </Step>
        <Step n={4} title="Allow this server (Shopify asks for it from 1 January 2027)">
          <p className="m-0">
            Dev Dashboard &gt; Organization settings &gt; Network policies: make a policy for this app and allow the cloud provider AWS, service EC2, region <b>{app.aws_region ?? 'of your Vercel project'}</b>. Do this after Connect works. If “Test Shopify” shows a 403 afterwards, the region is wrong.
          </p>
        </Step>
      </Guide>
    </Card>
  )
}
