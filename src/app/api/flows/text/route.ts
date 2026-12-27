import { withAuth, jsonBody, badRequest } from '@/lib/api'
import { getB2bConfig } from '@/lib/b2b/config'
import { MESSAGES } from '@/lib/b2b/facts'
import { offerOf } from '@/lib/b2b/offer'
import { submitTemplate, validateTemplate } from '@/lib/whatsapp/templates'
import { toNumbered, VARS, valuesFor } from '@/lib/workflows/vars'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Save the words of a message, written with {{first_name}} and the like.
 *
 * Meta approves a text word for word and an approved one cannot be changed
 * while it is in use. So a changed text becomes a new version with a name of
 * its own, and the old one goes on being sent until Meta says yes.
 */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<{ name?: string; title?: string; text?: string; category?: string; language?: string; submit?: boolean }>(request)
    const text = String(body.text ?? '').replace(/\r/g, '').trim()
    if (!text) badRequest('Write the message first')
    const { body: numbered, vars, unknown } = toNumbered(text)
    if (unknown.length) badRequest(`{{${unknown[0]}}} is not one of the blanks. Pick one from the list.`)

    const { data: old } = body.name ? await supabase.from('message_templates').select('*').eq('name', body.name).limit(1).maybeSingle() : { data: null }
    const ready = Object.values(MESSAGES).find((m) => m.template === body.name)
    const language = old?.language ?? (/^[a-z]{2}(_[A-Z]{2})?$/.test(body.language ?? '') ? body.language! : 'es')
    const offer = offerOf(await getB2bConfig(supabase, userId))
    const now = valuesFor(null, null, offer)
    const row = {
      user_id: userId, language, category: ['UTILITY', 'MARKETING'].includes(body.category ?? '') ? body.category! : old?.category ?? ready?.category ?? 'MARKETING',
      header_type: 'none', header_text: null, footer_text: old?.footer_text ?? null, buttons: [], body_text: numbered, vars,
      sample_values: { body: vars.map((v) => (VARS[v].offer ? now[v] : VARS[v].sample)), header: [] }, status: 'DRAFT', rejected_reason: null,
    }

    const same = old && old.body_text === numbered && old.category === row.category
    // Never seen by Meta: the draft itself changes.
    const inPlace = old && !old.meta_template_id && old.status === 'DRAFT'
    let saved = old
    if (!same) {
      const name = inPlace ? old.name : await freeName(supabase, old?.name ?? body.name ?? null, body.title ?? '')
      const issues = validateTemplate({ ...row, name })
      if (issues.length) badRequest(issues[0], { issues })
      const { data, error } = inPlace
        ? await supabase.from('message_templates').update(row).eq('id', old.id).select('*').single()
        : await supabase.from('message_templates').insert({ ...row, name }).select('*').single()
      if (error) badRequest(error.message)
      saved = data
    }
    let warning: string | undefined
    if (body.submit && ['DRAFT', 'REJECTED'].includes(saved.status)) {
      try {
        saved = await submitTemplate(supabase, userId, saved.id)
      } catch (e: any) {
        // The text is safe. Only sending it to Meta did not work.
        warning = `Saved, but not sent to Meta: ${e.message}`
      }
    }
    return { template: saved, previous: !same && !inPlace && old?.status === 'APPROVED' ? old.name : null, warning }
  })
}

/** "b2b_m1" → "b2b_m1_v2"; without a name one is made from the title. */
async function freeName(supabase: any, from: string | null, title: string): Promise<string> {
  const slug = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  const base = from ? from.replace(/_v\d+$/, '') : `wf_${slug || 'message'}`
  const { data } = await supabase.from('message_templates').select('name').like('name', `${base.replace(/[_%\\]/g, '\\$&')}%`)
  const taken = new Set((data ?? []).map((t: any) => t.name))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}_v${n}`)) return `${base}_v${n}`
}
