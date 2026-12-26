import { withAuth, badRequest } from '@/lib/api'
import { templateDrafts } from '@/lib/b2b/facts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Save the B2B texts as drafts. Sending them to Meta stays a separate click. */
export async function POST() {
  return withAuth(async ({ supabase, userId }) => {
    const drafts = templateDrafts()
    const { data: existing } = await supabase.from('message_templates').select('name').in('name', drafts.map((d) => d.name))
    // Never overwrite one that exists: it may already be approved or edited.
    const have = new Set((existing ?? []).map((t: any) => t.name))
    const rows = drafts.filter((d) => !have.has(d.name)).map((d) => ({
      user_id: userId,
      name: d.name,
      language: d.language,
      category: d.category,
      status: 'DRAFT',
      header_type: 'none',
      body_text: d.body_text,
      buttons: [],
      sample_values: { body: d.samples, header: [] },
    }))
    if (rows.length) {
      const { error } = await supabase.from('message_templates').insert(rows)
      if (error) badRequest(error.message)
    }
    return { created: rows.length, existing: have.size }
  })
}
