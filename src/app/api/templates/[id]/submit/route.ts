import { withAuth } from '@/lib/api'
import { submitTemplate } from '@/lib/whatsapp/templates'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** Submit a local draft to Meta for review. */
export async function POST(_request: Request, { params }: Params) {
  const { id } = await params
  return withAuth(async ({ supabase, userId }) => ({ template: await submitTemplate(supabase, userId, id) }))
}
