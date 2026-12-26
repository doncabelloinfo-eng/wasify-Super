import { APP_NAME } from '@/lib/brand'
import { graphFetch } from '@/lib/whatsapp/graph'
import { getB2bConfig, secretOf } from './config'
import { stageDef, type StageKey } from './facts'
import type { JobOutcome } from './jobs'

/** Meta drops events older than seven days; later than this there is no point. */
const MAX_AGE_MS = 7 * 86_400_000

/**
 * The body as text, not an object: lead IDs run to 17 digits and a JavaScript
 * number silently rounds those, which would credit somebody else's lead.
 */
export function stageEventBody(metaLeadId: string, stage: StageKey, at: Date): string | null {
  if (!/^\d{5,20}$/.test(metaLeadId)) return null
  const event = {
    event_name: stageDef(stage).event,
    event_time: Math.floor(at.getTime() / 1000),
    action_source: 'system_generated',
    user_data: { lead_id: '__LEAD__' },
    custom_data: { event_source: 'crm', lead_event_source: APP_NAME },
  }
  return JSON.stringify({ data: [event] }).replace('"__LEAD__"', metaLeadId)
}

export async function sendStageEvent(db: any, lead: any, stage: StageKey): Promise<JobOutcome> {
  if (lead.is_test || !lead.meta_lead_id) return { result: 'cancel', reason: 'not a real Meta lead' }

  const config = await getB2bConfig(db, lead.user_id)
  if (!config.capi_enabled) return { result: 'cancel', reason: 'lead-quality events are switched off' }
  const token = secretOf(config.capi_access_token)
  if (!config.dataset_id || !token) return { result: 'retry', error: 'the Meta dataset ID or its token is missing' }

  // The job row is the record of WHEN it happened; a retry must not redate it.
  const { data: job } = await db
    .from('b2b_jobs').select('created_at').eq('lead_id', lead.id).eq('kind', `CAPI:${stage}`).maybeSingle()
  const at = new Date(job?.created_at ?? lead.stage_at)
  if (Date.now() - at.getTime() > MAX_AGE_MS) return { result: 'fail', error: 'older than the seven days Meta accepts' }

  const body = stageEventBody(lead.meta_lead_id, stage, at)
  if (!body) return { result: 'cancel', reason: 'the lead ID is not a Meta lead ID' }

  const res = await graphFetch(`${config.dataset_id}/events`, token, { method: 'POST', body })
  return res.ok ? { result: 'done' } : { result: 'retry', error: res.error.message }
}
