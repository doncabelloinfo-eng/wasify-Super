import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

/** Paths that must stay reachable without a session. */
const PUBLIC_PAGES = ['/login', '/signup', '/auth/callback', '/forgot-password', '/reset-password']

/**
 * Webhooks and cron authenticate themselves (HMAC / bearer secret) and are
 * called by Meta, Shopify and Vercel — never by a signed-in browser.
 */
const PUBLIC_APIS = [
  '/api/whatsapp/webhook',
  '/api/meta/webhook',
  '/api/email/webhook', // Resend — signed with its own secret
  '/api/email/unsubscribe', // opened from an email, without a session
  '/api/shopify/webhook',
  '/api/shopify/install', // the App URL: Shopify signs the link, and it asks for the sign-in itself
  '/api/shopify/connect',
  '/api/shopify/callback',
  '/api/cron/',
  '/api/health',
  '/api/flow/', // Shopify Flow calls in with its own bearer secret
  '/api/stock/', // storefront back-in-stock signups — public by design
  '/proxy/', // Shopify App Proxy — authenticated by its own signature
  '/o/', // order-confirmation short links — customers have no session
  '/s/', // back-in-stock short links — same
]

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (PUBLIC_APIS.some((p) => pathname.startsWith(p))) return NextResponse.next()

  // Apps made before the install page existed have the bare address as App URL.
  if (pathname === '/' && request.nextUrl.searchParams.has('hmac') && request.nextUrl.searchParams.has('shop')) {
    const url = request.nextUrl.clone()
    url.pathname = '/api/shopify/install'
    return NextResponse.redirect(url)
  }

  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(list) {
          list.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
        },
      },
    }
  )

  // getUser() (not getSession) so the token is actually validated here.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const isPublicPage = PUBLIC_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))

  if (!user) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isPublicPage) {
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      url.search = ''
      url.searchParams.set('next', pathname + request.nextUrl.search)
      return NextResponse.redirect(url)
    }
    return response
  }

  // Signed in and sitting on an auth page — send them to the app. The reset
  // page is the exception: the emailed link signs you in BEFORE you choose
  // the new password.
  if (isPublicPage && pathname !== '/auth/callback' && pathname !== '/reset-password') {
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    url.search = ''
    return NextResponse.redirect(url)
  }

  return response
}

export const config = {
  // The app's own files open without a session: a phone asks for them without cookies.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest$|sw.js$|offline.html$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
}
