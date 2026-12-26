'use client'

import { useState } from 'react'
import Link from 'next/link'
import { supabaseBrowser } from '@/lib/supabase/client'
import { AuthShell } from '@/components/AuthShell'
import { Button, Input } from '@/components/ui'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [loading, setLoading] = useState(false)

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setLoading(true)

    const { error } = await supabaseBrowser().auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    })

    setLoading(false)
    if (error) setError(error.message)
    else setSent(true)
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="We will email you a link to choose a new one"
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {sent ? (
        <p className="text-[13.5px] leading-relaxed">
          If <b>{email}</b> has an account, a reset link is on its way. Open it in this same browser.
        </p>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
          <Input
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@yourstore.com"
          />

          {error && (
            <div
              className="rounded-lg px-3 py-2 text-[12.5px]"
              style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}
            >
              {error}
            </div>
          )}

          <Button type="submit" variant="primary" loading={loading} style={{ padding: '10px 14px', marginTop: 4 }}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthShell>
  )
}
