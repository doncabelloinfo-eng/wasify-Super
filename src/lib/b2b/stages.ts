import { notify } from '@/lib/contacts'
import { STAGES, PIPELINE_NAME, stageDef, stageIndex, type StageKey } from './facts'
import { cancelJobs, enqueueJob } from './jobs'
import { getB2bConfig } from './config'

/** The B2B pipeline, created on first use. Returns stage ids by key. */
export async function ensureB2bPipeline(
  db: any,
  userId: string
): Promise<{ pipelineId: string; stages: Record<StageKey, string> }> {
  const read = async () => {
    const { data } = await db
      .from('pipeline_stages')
      .select('id, pipeline_id, stage_key, created_at')
      .eq('user_id', userId)
      .not('stage_key', 'is', null)
      .order('created_at', { ascending: true })
    const rows = data ?? []
    if (!rows.length) return null
    // Two first leads at once could each create one; the oldest wins for both.
    const pipelineId = rows[0].pipeline_id
    const own = rows.filter((r: any) => r.pipeline_id === pipelineId)
    if (own.length < STAGES.length) return null
    return { pipelineId, stages: Object.fromEntries(own.map((r: any) => [r.stage_key, r.id])) as Record<StageKey, string> }
  }

  const existing = await read()
  if (existing) return existing

  const { data: pipeline, error } = await db
    .from('pipelines')
    .insert({ user_id: userId, name: PIPELINE_NAME })
    .select('id')
    .single()
  if (error) throw new Error(`pipeline: ${error.message}`)

  const { error: stageError } = await db.from('pipeline_stages').insert(
    STAGES.map((s, i) => ({
      user_id: userId, pipeline_id: pipeline.id, stage_key: s.key, name: s.name, position: i,
      win_probability: s.prob, is_won: !!s.won, is_lost: !!s.lost,
    }))
  )
  if (stageError) throw new Error(`pipeline stages: ${stageError.message}`)

  const created = await read()
  if (!created) throw new Error('The B2B pipeline could not be created')
  return created
}

export type MoveResult = { moved: boolean; from: StageKey; to: StageKey }

/**
 * Move a lead, and everything that follows from it.
 *
 * The one place a stage changes: the leads screen, a card dragged on the
 * pipeline board, the follow-up sequence and the agent all come through here,
 * so an event can never be sent from one door and forgotten at another.
 */
export async function moveLead(db: any, userId: string, lead: any, to: StageKey): Promise<MoveResult> {
  const from = lead.stage as StageKey
  if (from === to) return { moved: false, from, to }

  const now = new Date().toISOString()
  const closing = to === 'no_cualificado' || to === 'sin_respuesta'

  const patch: Record<string, unknown> = { stage: to, stage_at: now, closed_at: closing ? now : null }
  if (to === 'verificado') {
    patch.verification = 'approved'
    patch.verified_at = now
  }
  if (to === 'no_cualificado') patch.verification = 'rejected'

  // Conditional on the old stage, so two people clicking at once move it once.
  const { data: moved, error } = await db
    .from('b2b_leads')
    .update(patch)
    .eq('id', lead.id)
    .eq('user_id', userId)
    .eq('stage', from)
    .select('id')
  if (error) throw new Error(error.message)
  if (!moved?.length) return { moved: false, from, to }
  Object.assign(lead, patch)

  if (lead.deal_id) {
    const { stages } = await ensureB2bPipeline(db, userId)
    const def = stageDef(to)
    await db
      .from('deals')
      .update({ stage_id: stages[to], stage_entered_at: now, closed_at: def.won || def.lost ? now : null, next_action: null, next_action_at: null })
      .eq('id', lead.deal_id)
      .eq('user_id', userId)
  }

  await afterMove(db, userId, lead, to)
  return { moved: true, from, to }
}

const DAY = 86_400_000

async function afterMove(db: any, userId: string, lead: any, to: StageKey) {
  const config = await getB2bConfig(db, userId)
  const later = (days: number) => new Date(Date.now() + days * DAY)
  const message = (kind: string, runAfter?: Date) =>
    enqueueJob(db, lead, kind, { runAfter, held: !config.followups_enabled })

  if (config.capi_enabled && lead.meta_lead_id && !lead.is_test) await enqueueJob(db, lead, `CAPI:${to}`)

  if (to === 'no_cualificado' || to === 'sin_respuesta') {
    await cancelJobs(db, lead.id, 'lead closed', { messagesOnly: true })
    return
  }
  if (to !== 'nuevo' && to !== 'contactado') await cancelJobs(db, lead.id, `moved to ${to}`, { nudgesOnly: true })

  // Held or late messages must not announce what is already behind them.
  const past = ['kit_enviado', 'kit_recibido'].filter((s) => stageIndex(to) >= stageIndex(s as StageKey)).length
  if (past) await cancelJobs(db, lead.id, `already at ${to}`, { kinds: ['M4', 'M5'].slice(0, past) })

  const distributor = lead.segment === 'DIS'
  if (to === 'verificado') {
    if (config.shopify_sync_enabled) await enqueueJob(db, lead, 'SHOPIFY_CUSTOMER')
    // A distributor gets a call before anything about a kit.
    if (!distributor) await message('M4')
  }
  if (to === 'kit_enviado' && lead.tracking_url) await message('M5')
  if (to === 'kit_recibido' && !distributor) {
    await message('M6', later(3))
    if (lead.account_active_at) await message('M9', later(7))
    else if (!lead.shopify_company_id) await message('M7', later(7))
    // M7 asks them to request an account, and this one already has a request:
    // what is missing is our own yes.
    else await notify(db, userId, 'warning', `${lead.business_name || 'A B2B lead'} has the kit. Approve their company in Shopify and they get the first-order offer.`, `/leads?id=${lead.id}`)
  }
  if (to === 'cuenta') await cancelJobs(db, lead.id, 'account already open', { kinds: ['M7'] })
  if (to === 'primer_pedido' || to === 'activo') {
    await cancelJobs(db, lead.id, 'they already order', { kinds: ['M6', 'M7', 'M9'] })
  }
  if (to === 'primer_pedido') {
    if (!distributor) await message(lead.zone_status === 'taken' ? 'M8B' : 'M8')
  }
}

/**
 * A person gave this company permission to order in Shopify. Safe to call
 * twice: only the first call finds the account still closed.
 */
export async function accountApproved(db: any, userId: string, lead: any): Promise<boolean> {
  const now = new Date().toISOString()
  const { data: opened, error } = await db
    .from('b2b_leads').update({ account_active_at: now }).eq('id', lead.id).is('account_active_at', null).select('id')
  if (error) throw new Error(`account: ${error.message}`)
  if (!opened?.length) return false
  lead.account_active_at = now

  // Nobody approves a company they have not checked, so this is the check too.
  if (!lead.verified_at) await moveLead(db, userId, lead, 'verificado')
  await cancelJobs(db, lead.id, 'account already open', { kinds: ['M7'] })

  const config = await getB2bConfig(db, userId)
  // Before the kit has arrived the next message is about the kit, and M9
  // follows a week after it. Distributors get no kit.
  const kitDone = lead.stage === 'kit_recibido' || lead.stage === 'cuenta'
  if (kitDone || (lead.segment === 'DIS' && stageIndex(lead.stage) < stageIndex('primer_pedido'))) {
    await enqueueJob(db, lead, 'M9', { held: !config.followups_enabled })
    await moveLead(db, userId, lead, 'cuenta')
  }
  await notify(db, userId, 'success', `${lead.business_name || 'A B2B lead'}: wholesale account active in Shopify.`, `/leads?id=${lead.id}`)
  return true
}
