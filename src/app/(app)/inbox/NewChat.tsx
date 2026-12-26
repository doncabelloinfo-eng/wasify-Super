'use client'

import { useEffect, useState } from 'react'
import { contactAddress, contactLabel } from '@/lib/phone'
import { Button, Modal } from '@/components/ui'
import type { Channel } from './types'

export function NewChatModal({
  channel,
  open,
  onClose,
  onCreated,
}: {
  channel: Channel
  open: boolean
  onClose: () => void
  onCreated: (conversationId: string) => void
}) {
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<any[]>([])
  const byEmail = channel === 'email'

  // Most people are contacts already: a few letters are enough to find them.
  useEffect(() => {
    const q = address.trim()
    if (q.length < 2) return setFound([])
    let gone = false
    const timer = setTimeout(() => {
      fetch(`/api/contacts?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => !gone && setFound((json?.contacts ?? []).filter((c: any) => (byEmail ? c.email : c.phone)).slice(0, 5)))
        .catch(() => {})
    }, 300)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [address, byEmail])

  // A number typed for one inbox means nothing in the other.
  useEffect(() => {
    setAddress('')
    setError('')
  }, [channel])

  async function create(contactId?: string) {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(contactId ? { contact_id: contactId } : { [byEmail ? 'email' : 'phone']: address, name }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error ?? 'Could not start the chat')
        return
      }
      onCreated(json.conversation_id)
      setAddress('')
      setName('')
    } catch {
      setError('No connection. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={byEmail ? 'New email' : 'New WhatsApp chat'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => create()} disabled={!(byEmail ? /\S+@\S+\.\S+/.test(address) : address.replace(/\D/g, '').length >= 7)}>
            {byEmail ? 'Write email' : 'Start chat'}
          </Button>
        </>
      }
    >
      <label className="mb-3 block">
        <span className="mb-1.5 block text-[12.5px] font-medium">{byEmail ? 'Name or email address' : 'Name or phone number'}</span>
        <input
          type="text"
          autoCapitalize="off"
          spellCheck={false}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={byEmail ? 'nombre@negocio.es' : '+34 600 123 456'}
          className="w-full rounded-lg border px-3 py-2 text-[13px] outline-none"
          style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
        />
        <span className="mt-1 block text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
          {byEmail ? 'Pick a contact below, or type a new address.' : 'Pick a contact below, or type a new number with its country code.'}
        </span>
      </label>
      {found.map((c) => (
        <button
          key={c.id}
          disabled={busy}
          onClick={() => create(c.id)}
          className="mb-1.5 flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-[13px]"
          style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}
        >
          <b className="min-w-0 truncate">{contactLabel(c)}{c.company ? ` · ${c.company}` : ''}</b>
          <span className="shrink-0 text-[12px]" style={{ color: 'var(--w-muted)' }}>{byEmail ? c.email : contactAddress(c)}</span>
        </button>
      ))}
      <label className="mt-3 block">
        <span className="mb-1.5 block text-[12.5px] font-medium">Name of a new contact (optional)</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-lg border px-3 py-2 text-[13px] outline-none"
          style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
        />
      </label>
      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
      {!byEmail && (
        <div className="mt-3 text-[12px]" style={{ color: 'var(--w-muted)' }}>
          If they have not written in the last 24 hours, WhatsApp only lets you start with an approved template.
        </div>
      )}
    </Modal>
  )
}
