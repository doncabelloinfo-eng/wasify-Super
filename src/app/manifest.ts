import type { MetadataRoute } from 'next'
import { APP_NAME, iconUrl } from '@/lib/brand'

/**
 * What Chrome installs on the phone. It opens full screen with its own icon;
 * a long press on the icon goes straight to an inbox.
 *
 * Reachable without a session (see middleware.ts): browsers ask for it without
 * cookies, and a redirect to /login means "this site is not an app".
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: APP_NAME,
    short_name: APP_NAME,
    description: 'WhatsApp and email inbox, leads and dashboard.',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#0B1F16',
    theme_color: '#0B1F16',
    icons: [
      { src: iconUrl('icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: iconUrl('icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: iconUrl('icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'WhatsApp inbox', short_name: 'WhatsApp', url: '/inbox', icons: [{ src: iconUrl('icon-192.png'), sizes: '192x192' }] },
      { name: 'Email inbox', short_name: 'Email', url: '/inbox?ch=email', icons: [{ src: iconUrl('icon-192.png'), sizes: '192x192' }] },
      { name: 'B2B leads', short_name: 'Leads', url: '/leads', icons: [{ src: iconUrl('icon-192.png'), sizes: '192x192' }] },
    ],
  }
}
