/**
 * Where to go after signing in. Only a path of this app is accepted, so a
 * link to our own sign-in page can never end on somebody else's site.
 */
export function safeNext(next: string | null | undefined, fallback = '/'): string {
  if (!next || !next.startsWith('/') || /^\/[/\\]/.test(next) || /[\u0000-\u001f\\]/.test(next)) return fallback
  return next
}
