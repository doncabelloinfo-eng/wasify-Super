'use client'

import { useEffect, useState } from 'react'
import { Button, Input, Modal, Skeleton, useToast } from '@/components/ui'
import { CLOSED_STAGES, baseKind, messageFor, messageVars, renderMessage, stageDef, stageIndex, stageMessages, trackingLink, type StageKey } from '@/lib/b2b/facts'

/**
 * The question before a lead changes stage: what the customer will get, word
 * for word, and a way to move without sending it.
 */
export function MoveBox({ leadId, to, data: given, onClose, onMoved }: {
  leadId: string
  to: StageKey
  /** What /api/b2b/leads/[id] answers, when the caller already has it. */
  data?: any
  onClose: () => void
  onMoved: (json: any) => void
}) {
  const toast = useToast()
  const [data, setData] = useState<any>(given ?? null)
  const [tracking, setTracking] = useState<string>(given?.lead.tracking_url ?? '')
  const [busy, setBusy] = useState('')

  useEffect(() => {
    if (given) return
    fetch(`/api/b2b/leads/${leadId}`, { cache: 'no-store' })
      .then(async (r) => {
        const json = await r.json()
        if (!r.ok) throw new Error(json.error)
        setData(json)
        setTracking(json.lead.tracking_url ?? '')
      })
      .catch((e) => {
        toast(e.message || 'Could not open the lead', 'red')
        onClose()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId])

  const lead = data?.lead
  const contact = lead?.contacts
  const name = stageDef(to).name
  const closing = CLOSED_STAGES.includes(to)
  const link = trackingLink(tracking)
  const needsKit = to === 'kit_enviado'
  const blocked = !needsKit || !lead ? '' : lead.segment === 'DIS' ? 'Distributors get no kit.' : lead.segment === 'TIE' ? 'A shop gets the kit inside its first order, never as a parcel of its own.' : !lead.verified_at ? 'Verify the business first. A kit never goes out before that.' : ''

  const silentAnyway = lead?.is_test ? 'This is a test lead: nobody is messaged.' : contact?.opt_in_status === 'opted_out' ? 'They said STOP, so nothing is sent.'
    : lead?.source === 'meta_form' && !lead.consent ? 'The form gave no permission for WhatsApp and email. Nothing is sent unless they write to you first.' : ''
  const messages = lead && !silentAnyway
    ? stageMessages({ ...lead, tracking_url: needsKit ? link : lead.tracking_url }, to)
        .filter((m) => !data.jobs.some((j: any) => baseKind(j.kind) === m.kind))
        .map((m) => {
          const def = messageFor(m.kind, lead.segment)!
          return { ...m, text: renderMessage(def.body, messageVars(def, { ...lead, tracking_url: needsKit ? link : lead.tracking_url }, contact?.name)) }
        })
    : []
  const goesOut = messages.length > 0 && data.followups_enabled
  const waiting = data?.jobs.filter((j: any) => j.text && ['held', 'pending'].includes(j.status)).length ?? 0

  const warnings = !lead ? [] : [
    to === 'verificado' && !data.media.length && !lead.verification_note && 'They have not sent any proof yet.',
    to === 'verificado' && missing(lead).length > 0 && `Still missing: ${missing(lead).join(', ')}.`,
    !closing && !lead.closed_at && stageIndex(to) < stageIndex(lead.stage) && 'This is a step back.',
    closing && waiting > 0 && `${waiting} scheduled ${waiting === 1 ? 'message' : 'messages'} will be cancelled.`,
  ].filter(Boolean) as string[]

  async function move(silent: boolean) {
    setBusy(silent ? 'silent' : 'move')
    try {
      const res = await fetch(`/api/b2b/leads/${leadId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'move', stage: to, silent, ...(needsKit ? { tracking_url: tracking } : {}) }),
      })
      const json = await res.json()
      if (!res.ok) return toast(json.error ?? 'Could not move the lead', 'red')
      toast(`Moved to ${name}`)
      onMoved(json)
    } catch {
      toast('No connection. The lead was not moved.', 'red')
    } finally {
      setBusy('')
    }
  }

  const ready = !!lead && !blocked && (!needsKit || !!link)
  return (
    <Modal
      open small onClose={onClose} width={480}
      title={closing ? `Close this lead as ${name.toLowerCase()}?` : `Move to ${name}?`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {messages.length > 0 && <Button disabled={!ready || !!busy} loading={busy === 'silent'} onClick={() => move(true)}>Move without a message</Button>}
          <Button variant={closing ? 'danger' : 'primary'} disabled={!ready || !!busy} loading={busy === 'move'} onClick={() => move(false)}>
            {closing ? 'Close the lead' : goesOut ? 'Move and send' : 'Move'}
          </Button>
        </>
      }
    >
      {!lead ? <Skeleton h={90} /> : (
        <div className="flex flex-col gap-3 text-[13.5px] leading-relaxed">
          <div><b>{lead.business_name || contact?.name || 'This lead'}</b> is now in {stageDef(lead.stage).name}.</div>
          {blocked && <Note>{blocked}</Note>}
          {warnings.map((w) => <Note key={w}>{w}</Note>)}
          {needsKit && !blocked && (
            <Input
              label="Tracking link or Correos number" value={tracking} onChange={(e) => setTracking(e.target.value)} autoFocus
              hint={tracking.trim() && !link ? 'That is not a link or a tracking number' : link && link !== tracking.trim() ? link : undefined}
            />
          )}
          {!blocked && (messages.length ? messages.map((m) => (
            <div key={m.kind} className="rounded-lg px-3 py-2.5" style={{ background: 'var(--w-canvas)' }}>
              <div className="mb-1 text-[12px] font-semibold" style={{ color: 'var(--w-muted)' }}>
                {contact?.phone ? 'WhatsApp' : 'Email'}, {!data.followups_enabled ? 'when you press Send now in the lead' : m.days ? `in ${m.days} days` : 'now, between 09:00 and 20:00 in Spain'}
              </div>
              <div lang="es">{m.text}</div>
            </div>
          )) : <div style={{ color: 'var(--w-muted)' }}>{silentAnyway || 'The customer gets no message.'}</div>)}
        </div>
      )}
    </Modal>
  )
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-lg px-3 py-2 text-[13px]" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>{children}</div>
)

const missing = (lead: any) => [
  !lead.business_name && 'business name', !lead.segment && 'type of business',
  lead.segment !== 'DIS' && !lead.postal_code && 'postal code', lead.segment !== 'DIS' && !lead.address && 'shipping address',
].filter(Boolean) as string[]
