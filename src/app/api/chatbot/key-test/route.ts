import { withAuth, badRequest } from '@/lib/api'
import { agentConfigured } from '@/lib/ai/agent'
import { testClaude } from '@/lib/ai/selftest'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** "Test the key" on the AI Chatbot page: four small questions about an invented salon. */
export async function POST() {
  return withAuth(async () => {
    if (!agentConfigured()) badRequest('Add ANTHROPIC_API_KEY in Vercel and redeploy first')
    return { results: await testClaude() }
  })
}
