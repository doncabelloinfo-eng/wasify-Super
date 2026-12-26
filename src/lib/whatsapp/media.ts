import type { SupabaseClient } from '@supabase/supabase-js'
import { graphFetch } from './graph'
import { MEDIA_BUCKET, mediaPath, toMediaRef } from './media-ref'

/** Supabase's per-file ceiling on the Free plan; the bucket enforces the same. */
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024

export type SavedMedia =
  | { ok: true; ref: string; mime: string; size: number }
  | { ok: false; reason: string }

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'application/pdf': 'pdf',
}

/**
 * One file per Meta media id. The path is deterministic on purpose: Meta
 * retries a slow webhook, and the retry must overwrite its own file instead
 * of leaving a second copy that no message points to.
 */
export function mediaStoragePath(userId: string, mediaId: string, mime: string): string {
  const ext = EXTENSIONS[mime.split(';')[0].trim().toLowerCase()] ?? 'bin'
  return `${userId}/${mediaId.replace(/[^\w-]/g, '')}.${ext}`
}

/**
 * Copy an inbound file from Meta into the private bucket.
 *
 * Never throws: a file we could not keep must not cost us the message it
 * came with. The reason goes back to the caller, which records it.
 */
export async function saveInboundMedia(
  db: SupabaseClient<any, any, any>,
  args: { userId: string; mediaId: string; token: string }
): Promise<SavedMedia> {
  const meta = await graphFetch<{ url: string; mime_type: string; file_size?: number }>(args.mediaId, args.token)
  if (!meta.ok) return { ok: false, reason: `Meta did not return the file: ${meta.error.message}` }

  const mime = meta.data.mime_type || 'application/octet-stream'
  if (Number(meta.data.file_size ?? 0) > MAX_MEDIA_BYTES) return { ok: false, reason: 'File is larger than 50 MB' }

  try {
    const res = await fetch(meta.data.url, {
      headers: { Authorization: `Bearer ${args.token}` },
      cache: 'no-store',
    })
    if (!res.ok) return { ok: false, reason: `Download from Meta failed (${res.status})` }

    const file = Buffer.from(await res.arrayBuffer())
    if (file.length > MAX_MEDIA_BYTES) return { ok: false, reason: 'File is larger than 50 MB' }

    const path = mediaStoragePath(args.userId, args.mediaId, mime)
    const { error } = await db.storage.from(MEDIA_BUCKET).upload(path, file, { contentType: mime, upsert: true })
    if (error) return { ok: false, reason: `Storage refused the file: ${error.message}` }

    return { ok: true, ref: toMediaRef(path), mime, size: file.length }
  } catch (e: any) {
    return { ok: false, reason: `Could not save the file: ${e?.message ?? e}` }
  }
}

/**
 * Delete what these contacts sent. Call it before deleting the contacts:
 * their messages go with them, and then nothing points at the files any more.
 */
export async function removeFilesOf(db: SupabaseClient | any, contactIds: string[]): Promise<void> {
  for (let i = 0; i < contactIds.length; i += 50) {
    const batch = contactIds.slice(i, i + 50)
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db
        .from('messages').select('media_url').in('contact_id', batch).like('media_url', `%${MEDIA_BUCKET}/%`).order('id').range(from, from + 999)
      if (error) throw new Error(`stored files: ${error.message}`)
      const paths = (data ?? []).map((m: any) => mediaPath(m.media_url)).filter(Boolean) as string[]
      if (paths.length) {
        const { error: refused } = await db.storage.from(MEDIA_BUCKET).remove(paths)
        if (refused) throw new Error(`stored files: ${refused.message}`)
      }
      if ((data?.length ?? 0) < 1000) break
    }
  }
}
