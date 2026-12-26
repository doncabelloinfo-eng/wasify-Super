'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button, Card, CardTitle, Pill, relTime, useToast } from '@/components/ui'
import { APP_NAME } from '@/lib/brand'
import { alertState, alertsOff, alertsOn, canInstall, install, isInstalled, onInstallChange, testAlert, type AlertState } from '@/lib/push-client'

const step = 'mt-1 text-[12.5px] leading-relaxed'

/** Settings › Phone app: install it, and switch alerts on for this device. */
export function PhoneApp() {
  const toast = useToast()
  const [app, setApp] = useState({ installed: false, offer: false })
  const [alerts, setAlerts] = useState<AlertState | null>(null)
  const [devices, setDevices] = useState<Array<{ id: string; label: string | null; created_at: string }>>([])
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setApp({ installed: isInstalled(), offer: canInstall() })
    setAlerts(await alertState())
    const res = await fetch('/api/push', { cache: 'no-store' })
    if (res.ok) setDevices((await res.json()).devices)
  }, [])

  useEffect(() => {
    refresh()
    return onInstallChange(refresh)
  }, [refresh])

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true)
    try {
      await work()
      toast(done)
    } catch (e: any) {
      toast(e.message, 'red')
    } finally {
      setBusy(false)
      refresh()
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardTitle title="Install on your phone" right={app.installed ? <Pill tone="green">Installed</Pill> : undefined} />
        {app.installed ? (
          <div className={step} style={{ color: 'var(--w-muted)' }}>You are using the installed app.</div>
        ) : app.offer ? (
          <Button variant="primary" onClick={() => install().then((ok) => ok && toast(`${APP_NAME} is being installed`))}>Install {APP_NAME}</Button>
        ) : (
          <ol className="m-0 list-decimal pl-5">
            <li className={step}>Open this page in Chrome on your Android phone and sign in.</li>
            <li className={step}>Tap ⋮ at the top right, then “Add to Home screen” or “Install app”.</li>
            <li className={step}>Open {APP_NAME} from its new icon, come back here and turn on alerts.</li>
          </ol>
        )}
      </Card>

      <Card>
        <CardTitle
          title="Alerts on this device"
          sub="New WhatsApp messages and emails, new leads, and chats that need you"
          right={alerts === 'on' ? <Pill tone="green">On</Pill> : undefined}
        />
        {alerts === 'blocked' && (
          <div className={step}>Alerts are blocked for this site. In Chrome open ⋮ › Settings › Site settings › Notifications, allow {APP_NAME}, and come back.</div>
        )}
        {alerts === 'unsupported' && <div className={step}>This browser cannot show alerts. Use Chrome, or on an iPhone install the app first.</div>}
        {alerts === 'off' && <Button variant="primary" loading={busy} onClick={() => run(alertsOn, 'Alerts are on')}>Turn on alerts</Button>}
        {alerts === 'on' && (
          <div className="flex flex-wrap gap-2">
            <Button loading={busy} onClick={() => run(testAlert, 'Sent. Leave the app open in the background to see it.')}>Send a test alert</Button>
            <Button variant="ghost" disabled={busy} onClick={() => run(alertsOff, 'Alerts are off on this device')}>Turn off</Button>
          </div>
        )}
        {devices.length > 0 && (
          <div className="mt-4 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
            Devices with alerts: {devices.map((d) => `${d.label ?? 'Device'} (${relTime(d.created_at)})`).join(' · ')}
          </div>
        )}
      </Card>
    </div>
  )
}
