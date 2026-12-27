import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { agentConfigured, agentModel } from '@/lib/ai/agent'
import { readCredit } from '@/lib/ai/spend'
import { LOW_CREDIT, voiceConfigured } from '@/lib/ai/voice'
import { speech } from '@/lib/speech'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  return withAuth(async ({ supabase, userId }) => {
    const [config, rules, faqs, handoffs, desk, credit] = await Promise.all([
      supabase.from('chatbot_config').select('*').eq('user_id', userId).maybeSingle(),
      supabase.from('chatbot_rules').select('*').order('priority', { ascending: false }),
      supabase.from('chatbot_faqs').select('*').order('used_count', { ascending: false }),
      supabase
        .from('chatbot_handoffs')
        .select('*, contacts:contact_id (name, phone, email)')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase.from('b2b_config').select('voice_report, voice_level').eq('user_id', userId).maybeSingle(),
      readCredit(supabase, userId),
    ])

    return {
      config: config.data,
      rules: rules.data ?? [],
      faqs: faqs.data ?? [],
      handoffs: handoffs.data ?? [],
      ai: { key: agentConfigured(), model: agentModel(), credit },
      voice: {
        key: voiceConfigured(), service: speech.name, key_name: speech.keyName, model: speech.model(), low: LOW_CREDIT,
        report: desk.data?.voice_report ?? null, used_up: desk.data?.voice_level === 2,
      },
    }
  })
}

/** The monthly Claude credit and the day it comes. The next call works out the alert again. */
async function saveCredit(db: any, userId: string, body: any) {
  const patch: Record<string, unknown> = { ai_credit_level: 0, ai_credit_cycle: null }
  if ('ai_credit' in body) {
    const credit = Number(body.ai_credit)
    if (!(credit > 0 && credit <= 100_000)) badRequest('The monthly credit is an amount in dollars, for example 200')
    patch.ai_credit = Math.round(credit * 100) / 100
  }
  if ('ai_credit_day' in body) {
    const day = Number(body.ai_credit_day)
    if (!Number.isInteger(day) || day < 1 || day > 31) badRequest('The renewal day is a number from 1 to 31')
    patch.ai_credit_day = day
  }
  const { error } = await db.from('b2b_config').upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' })
  if (error) throw new Error(error.message)
  return readCredit(db, userId)
}

export async function PATCH(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody(request)
    if ('ai_credit' in body || 'ai_credit_day' in body) return { credit: await saveCredit(supabase, userId, body) }

    const patch: Record<string, unknown> = {}
    for (const k of [
      'rules_enabled', 'faq_enabled', 'business_hours_only', 'handoff_enabled', 'handoff_rules',
      'ai_persona', 'ai_tone', 'ai_languages', 'ai_allowed_topics', 'ai_confidence_threshold',
    ]) {
      if (k in body) patch[k] = body[k]
    }

    if ('ai_mode' in body) {
      if (!['draft', 'first_contact', 'full'].includes(body.ai_mode)) badRequest('Unknown AI mode')
      patch.ai_mode = body.ai_mode
    }
    if ('ai_enabled' in body) {
      if (body.ai_enabled && !agentConfigured()) badRequest('Add ANTHROPIC_API_KEY in Vercel and redeploy first')
      patch.ai_enabled = !!body.ai_enabled
      // Messages from before this moment are never answered on their own.
      if (body.ai_enabled) patch.ai_enabled_at = new Date().toISOString()
    }

    const { data, error } = await supabase
      .from('chatbot_config')
      .upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' })
      .select('*')
      .single()

    if (error) throw new Error(error.message)
    return { config: data }
  })
}
