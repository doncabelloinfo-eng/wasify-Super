/**
 * Where an inbound file lives, as stored in `messages.media_url`.
 *
 * Files sit in a PRIVATE bucket, so the row keeps a reference
 * (`storage://wa-media/<user>/<file>`) rather than a link anyone could open.
 * This module has no server imports: the Inbox uses it in the browser too.
 */

export const MEDIA_BUCKET = 'wa-media'

const PREFIX = `storage://${MEDIA_BUCKET}/`

export function toMediaRef(path: string): string {
  return `${PREFIX}${path}`
}

/** The path inside the bucket, or null when this is not one of our references. */
export function mediaPath(ref: string | null | undefined): string | null {
  return ref?.startsWith(PREFIX) ? ref.slice(PREFIX.length) || null : null
}

/**
 * What the Inbox puts in `src` / `href`. Stored files go through our own
 * signed-in route; older rows (inline data URLs, template header links)
 * already carry something the browser can open.
 */
export function mediaSrc(message: { id: string; media_url: string | null }): string | null {
  if (!message.media_url) return null
  return mediaPath(message.media_url) ? `/api/media/${message.id}` : message.media_url
}
