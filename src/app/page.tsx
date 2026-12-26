import { redirect } from 'next/navigation'
import { getUser } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/** Phone and computer both start on the dashboard: "Needs you" is its first card. */
export default async function Home() {
  const user = await getUser()
  redirect(user ? '/dashboard' : '/login')
}
