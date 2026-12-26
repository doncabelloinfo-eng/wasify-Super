'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { supabaseBrowser } from '@/lib/supabase/client'
import { AuthShell } from '@/components/AuthShell'
import { Button, Input } from '@/components/ui'

const MIN_LENGTH = 10

/**
 * Landing page of the emailed link. The Supabase client swaps the link's code
 * for a session on load; without that session there is nothing to update.
 */
export default function ResetPasswordPage() {
  const [ready, setReady] = useState<boolean | null>(null)
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    supabaseBrowser()
      .auth.getSession()
      .then(({ data }) => setReady(!!data.session))
      .catch(() => setReady(false))
  }, [])

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (password.length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters`)
    if (password !== repeat) return setError('The two passwords do not match')

    setError('')
    setLoading(true)
    const { error } = await supabaseBrowser().auth.updateUser({ password })

    if (error) {
      setError(error.message)
      setLoading(false)
      return
    }
    window.location.assign('/')
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="You will be signed in right after"
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {ready === false ? (
        <p className="text-[13.5px] leading-relaxed">
          This link has expired or was opened in a different browser.{' '}
          <Link href="/forgot-password">Request a new one</Link>
        </p>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Input
            label="Repeat new password"
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />

          {error && (
            <div
              className="rounded-lg px-3 py-2 text-[12.5px]"
              style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}
            >
              {error}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            loading={loading || ready === null}
            style={{ padding: '10px 14px', marginTop: 4 }}
          >
            Save password
          </Button>
        </form>
      )}
    </AuthShell>
  )
}
