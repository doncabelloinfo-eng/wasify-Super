import type { Metadata, Viewport } from 'next'
import { APP_NAME, BUSINESS_NAME, iconUrl } from '@/lib/brand'
import './globals.css'

export const metadata: Metadata = {
  title: `${APP_NAME} | ${BUSINESS_NAME} B2B`,
  description: `WhatsApp and email inbox, B2B leads and dashboard of ${BUSINESS_NAME}.`,
  icons: { icon: iconUrl('favicon.svg'), apple: iconUrl('apple-touch-icon.png') },
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: APP_NAME,
    // Matches the dark sidebar, so the iOS status bar blends into the shell.
    statusBarStyle: 'black-translucent',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Let the layout paint under the notch / home indicator; the .w-safe-*
  // helpers in globals.css add the insets back where they matter.
  viewportFit: 'cover',
  // The keyboard shrinks the page, so the message box stays above it.
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F7F9FB' },
    { media: '(prefers-color-scheme: dark)', color: '#0F172A' },
  ],
}

/** Applies the saved theme before first paint so dark mode never flashes white. */
const THEME_BOOTSTRAP = `
(function(){try{
  var s=localStorage.getItem('wasify-theme');
  var d=s?s==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches;
  if(d)document.documentElement.setAttribute('data-dark','');
}catch(e){}})();
`

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Manrope:wght@600;700;800&family=JetBrains+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
