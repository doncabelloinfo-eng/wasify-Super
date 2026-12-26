'use client'

import { createBrowserClient } from '@supabase/ssr'
import type { RealtimeChannel } from '@supabase/supabase-js'

/**
 * Browser client — anon key only. Every read is filtered by RLS
 * (`auth.uid() = user_id`), so pages never need an explicit tenant filter.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
}

let singleton: ReturnType<typeof createClient> | null = null

/** Shared instance so realtime channels are not duplicated across components. */
export function supabaseBrowser() {
  if (!singleton) singleton = createClient()
  return singleton
}

type Live = Pick<ReturnType<typeof createClient>, 'channel' | 'removeChannel' | 'realtime'>
let listeners = 0

/**
 * Calls back when rows change. Returns the function that stops it.
 *
 * The login has to be known BEFORE the channel joins. The library reads it at
 * that moment and does not send it afterwards, and without a login row level
 * security leaves out every change: connected, no error, and never any news.
 */
export function listen(name: string, bind: (channel: RealtimeChannel) => RealtimeChannel, sb: Live = supabaseBrowser()): () => void {
  // A name of its own each time: asking for one that is still closing returns
  // the old channel, which then closes under the new listener.
  const channel = bind(sb.channel(`${name}-${++listeners}`))
  let stopped = false
  sb.realtime.setAuth()
    .catch((e: unknown) => console.warn('[live] could not read the login', e))
    .then(() => {
      if (!stopped) channel.subscribe()
    })
  return () => {
    stopped = true
    sb.removeChannel(channel)
  }
}
