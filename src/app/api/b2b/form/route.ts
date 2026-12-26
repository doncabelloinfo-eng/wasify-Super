import { withAuth, badRequest, jsonBody } from '@/lib/api'
import { getB2bConfig, secretOf } from '@/lib/b2b/config'
import type { ConsentBox } from '@/lib/b2b/form'
import { listForms, readForm } from '@/lib/meta/form'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function page(supabase: any, userId: string) {
  const config = await getB2bConfig(supabase, userId)
  const token = secretOf(config.page_access_token)
  if (!config.page_id || !token) return badRequest('Choose the Page in Integrations first')
  const list = await listForms(config.page_id, token)
  if (!list.ok) return badRequest(`Meta does not show the lead forms: ${list.error}`)
  return { config, token, forms: list.forms }
}

/** The forms of the Page, and how leads of the chosen one are read. */
export async function GET() {
  return withAuth(async ({ supabase, userId }) => {
    const { config, token, forms } = await page(supabase, userId)
    const now = config.lead_form_id ? await readForm(config.lead_form_id, token) : null
    return { forms, chosen: now?.ok ? { ...now.form, boxes: config.lead_form_boxes } : null, problem: now && !now.ok ? now.error : null }
  })
}

/** Take leads from this form. `uses` says what a box is for when its own words were not clear. */
export async function POST(request: Request) {
  return withAuth(async ({ supabase, userId }) => {
    const body = await jsonBody<any>(request)
    const id = String(body.id ?? '')
    const { token, forms } = await page(supabase, userId)
    if (!forms.some((f) => String(f.id) === id)) badRequest('This form is not on the chosen Page')
    const read = await readForm(id, token)
    if (!read.ok) return badRequest(`Meta does not show this form: ${read.error}`)

    const uses = body.uses && typeof body.uses === 'object' ? body.uses : {}
    const boxes = read.form.boxes.map((b): ConsentBox => {
      if (!Object.hasOwn(uses, b.key)) return b
      const use = ['contact', 'call'].includes(uses[b.key]) ? uses[b.key] : null
      if (use === 'call' && b.required) badRequest('A box nobody can leave empty cannot be the permission for calls')
      return { ...b, use }
    })
    const { error } = await supabase.from('b2b_config')
      .update({ lead_form_id: id, lead_form_name: read.form.name, lead_form_boxes: boxes }).eq('user_id', userId)
    if (error) badRequest(error.message)
    return { forms, chosen: { ...read.form, boxes }, problem: null }
  })
}
