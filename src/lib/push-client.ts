/**
 * The phone side of the app: installing it, and alerts on this device.
 * Browser only.
 */

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let waiting: InstallPrompt | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((l) => l())

if (typeof window !== 'undefined') {
  // Chrome offers this once, early; keep it for the button in Settings.
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    waiting = e as InstallPrompt
    tell()
  })
  window.addEventListener('appinstalled', () => {
    waiting = null
    tell()
  })
}

export function onInstallChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const canInstall = () => !!waiting
export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true

export async function install(): Promise<boolean> {
  const offer = waiting
  if (!offer) return false
  await offer.prompt()
  const { outcome } = await offer.userChoice
  // One offer can only be used once.
  waiting = null
  tell()
  return outcome === 'accepted'
}

export function registerWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch((e) => console.error('[app] worker', e))
}

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null

export type AlertState = 'on' | 'off' | 'blocked' | 'unsupported'

export async function alertState(): Promise<AlertState> {
  if (!supported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && (await current()) ? 'on' : 'off'
}

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'That did not work. Try again.')
  return json
}

const deviceName = () => {
  const ua = navigator.userAgent
  const what = /Android/.test(ua) ? 'Android phone' : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Windows/.test(ua) ? 'Windows PC' : /Mac/.test(ua) ? 'Mac' : 'Device'
  return isInstalled() ? `${what}, app` : `${what}, browser`
}

export async function alertsOn(): Promise<void> {
  if (!supported()) throw new Error('This browser cannot show alerts')
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Alerts are not allowed on this device yet')
  const { public_key } = await call('/api/push', 'GET')
  registerWorker()
  const worker = await navigator.serviceWorker.ready
  const options = { userVisibleOnly: true, applicationServerKey: public_key as string }
  let sub: PushSubscription
  try {
    sub = await worker.pushManager.subscribe(options)
  } catch {
    // An older sign-up made with another key blocks a new one.
    await (await worker.pushManager.getSubscription())?.unsubscribe()
    sub = await worker.pushManager.subscribe(options)
  }
  await call('/api/push', 'POST', { subscription: sub.toJSON(), label: deviceName() })
}

export async function alertsOff(): Promise<void> {
  const sub = supported() ? await current() : null
  if (!sub) return
  await call('/api/push', 'DELETE', { endpoint: sub.endpoint }).catch(() => {})
  await sub.unsubscribe()
}

/** Whoever signs out must not keep getting the chats on that device. */
export const alertsOffQuietly = () => Promise.race([alertsOff().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])

export const testAlert = () => call('/api/push/test', 'POST')
