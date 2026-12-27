import { decrypt } from '@/lib/crypto'
import type { ConsentBox } from './form'

export type B2bConfig = {
  user_id: string
  page_id: string | null
  page_name: string | null
  page_access_token: string | null
  /** The one form leads are taken from, and what its checkboxes mean. */
  lead_form_id: string | null
  lead_form_name: string | null
  lead_form_boxes: ConsentBox[]
  verify_token: string | null
  dataset_id: string | null
  capi_access_token: string | null
  intake_enabled: boolean
  first_message_enabled: boolean
  followups_enabled: boolean
  shopify_sync_enabled: boolean
  capi_enabled: boolean
  alert_phone: string | null
  price_list_id: string | null
  last_polled_at: string | null
  retention_mode: 'off' | 'report' | 'delete'
  retention_days: number
  storage_level: number
  email_enabled: boolean
  email_fallback_enabled: boolean
  email_from_name: string | null
  email_address: string | null
  email_api_key: string | null
  email_webhook_secret: string | null
  company_request_enabled: boolean
  /** Only what was changed in Settings > Offer. Read it with offerOf(config). */
  offer: unknown
  [key: string]: any
}

/** No row means nothing was ever switched on. */
const OFF = {
  page_id: null, page_name: null, page_access_token: null, lead_form_id: null, lead_form_name: null, lead_form_boxes: [], verify_token: null, dataset_id: null,
  capi_access_token: null, intake_enabled: false, first_message_enabled: false, followups_enabled: false,
  shopify_sync_enabled: false, capi_enabled: false, alert_phone: null, price_list_id: null,
  last_polled_at: null, retention_mode: 'report' as const, retention_days: 90, storage_level: 0,
  email_enabled: false, email_fallback_enabled: false, email_from_name: null, email_address: null,
  email_api_key: null, email_webhook_secret: null, company_request_enabled: false, offer: {},
}

export async function getB2bConfig(db: any, userId: string): Promise<B2bConfig> {
  const { data } = await db.from('b2b_config').select('*').eq('user_id', userId).maybeSingle()
  return { ...OFF, user_id: userId, ...(data ?? {}) }
}

export function secretOf(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    return decrypt(value)
  } catch {
    return null
  }
}
