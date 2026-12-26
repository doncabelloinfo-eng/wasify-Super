/* Wasify on the phone: alerts, and a page for when there is no connection.
   Nothing else is ever stored, so chats and numbers are always the live ones. */
const CACHE = 'wasify-1'
const OFFLINE = '/offline.html'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)))
})

self.addEventListener('push', (event) => {
  let alert = {}
  try { alert = event.data.json() } catch { /* an empty push still has to show something */ }
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // They are looking at the app: the screen already shows it.
    if (pages.some((p) => p.focused && p.visibilityState === 'visible')) return
    await self.registration.showNotification(alert.title || 'New message', {
      body: alert.body || '',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: alert.tag || undefined,
      renotify: !!(alert.tag && alert.loud),
      data: { link: alert.link || '/dashboard' },
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const wanted = new URL((event.notification.data && event.notification.data.link) || '/dashboard', self.location.origin)
  const url = wanted.origin === self.location.origin ? wanted.href : self.location.origin
  event.waitUntil((async () => {
    const [page] = await self.clients.matchAll({ type: 'window' })
    if (!page) return self.clients.openWindow(url)
    try {
      await page.focus()
      await page.navigate(url)
    } catch {
      await self.clients.openWindow(url)
    }
  })())
})
