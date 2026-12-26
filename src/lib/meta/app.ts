import { decrypt, hmacHex, safeEqual } from '@/lib/crypto'

/**
 * The one Meta app of an account, and its System User token. Saved on the
 * Integrations screen; App ID and secret fall back to the environment.
 *
 * The token has no such fallback on purpose: anybody can sign up, and every
 * account would be able to use a token of the environment.
 */
export type MetaApp = { appId: string | null; appSecret: string | null; token: string | null }

function open(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    return decrypt(value) || null
  } catch {
    return null
  }
}

const digits = (value: string | null | undefined) => (/^\d{5,20}$/.test(value?.trim() ?? '') ? value!.trim() : null)

/** Older rows hold the App ID as plain text, and sometimes something else entirely. */
export const appIdOf = (row: any): string | null => digits(row?.app_id) ?? digits(open(row?.app_id)) ?? digits(process.env.META_APP_ID)

export function metaApp(row: any): MetaApp {
  return { appId: appIdOf(row), appSecret: open(row?.app_secret) ?? process.env.META_APP_SECRET ?? null, token: open(row?.meta_token) }
}

/** The app itself asking, not a person or a System User. */
export const appToken = (app: { appId: string | null; appSecret: string | null }) => (app.appId && app.appSecret ? `${app.appId}|${app.appSecret}` : null)

export type Signer = 'any' | Set<string>

/**
 * Whose news a webhook delivery may bring. The app of the environment speaks
 * for every account, as it always did. An app saved on an account speaks for
 * that account alone, however the body is worded.
 *
 * `owners` is only asked for when the first check fails: the rows, with
 * user_id and app_secret, of the accounts named in the body.
 */
export async function webhookSigner(raw: string, signature: string, owners: () => Promise<any[]>): Promise<Signer | 'invalid' | 'unconfigured'> {
  const signedWith = (secret: string) => safeEqual(signature, `sha256=${hmacHex(secret, raw)}`)
  const shared = process.env.META_APP_SECRET
  if (shared && signedWith(shared)) return 'any'

  const own = (await owners()).map((row) => ({ userId: row.user_id as string, secret: open(row.app_secret) })).filter((o) => o.secret)
  const allowed = new Set(own.filter((o) => signedWith(o.secret!)).map((o) => o.userId))
  if (allowed.size) return allowed
  return shared || own.length ? 'invalid' : 'unconfigured'
}

export const maySpeakFor = (signer: Signer, userId: string) => signer === 'any' || signer.has(userId)
