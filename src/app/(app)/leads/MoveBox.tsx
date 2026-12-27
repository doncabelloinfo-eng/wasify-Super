'use client'

import { useEffect, useState } from 'react'
import { Button, Input, Modal, Skeleton, useToast } from '@/components/ui'
import { CLOSED_STAGES, baseKind, stageDef, stageIndex, trackingLink, type StageKey } from '@/lib/b2b/facts'
import { kitRule } from '@/lib/b2b/offer'
import { library, wordsOf } from '@/lib/workflows/message'
import { isMessage, preview, startsAtStage, type Facts, type Flow, type FlowNode } from '@/lib/workflows/model'
import { valuesFor } from '@/lib/workflows/vars'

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
  const rule = data ? kitRule(data.offer, lead.segment) : null
  const blocked = !needsKit || !lead ? '' : rule === 'none' ? 'This type of business gets no free kit. You can change that in Settings, Offer.' : rule === 'with_first_order' ? 'This type of business gets the kit inside its first order, never as a parcel of its own.' : !lead.verified_at ? 'Verify the business first. A kit never goes out before that.' : ''

  const silentAnyway = lead?.is_test ? 'This is a test lead: nobody is messaged.' : contact?.is_blocked ? 'Their number is blocked, so nothing is sent.' : contact?.opt_in_status === 'opted_out' ? 'They said STOP, so nothing is sent.'
    : lead?.source === 'meta_form' && !lead.consent ? 'The form gave no permission for WhatsApp and email. Nothing is sent unless they write to you first.' : ''
  const messages = lead && !silentAnyway && data.facts ? messagesAt(to, data, needsKit ? link ?? '' : lead.tracking_url) : []
  const goesOut = messages.some((m) => m.live && !m.minutes)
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
            <div key={`${m.flow}${m.key}`} className="rounded-lg px-3 py-2.5" style={{ background: 'var(--w-canvas)' }}>
              <div className="mb-1 text-[12px] font-semibold" style={{ color: 'var(--w-muted)' }}>
                {contact?.phone && !m.email ? 'WhatsApp' : 'Email'}, {later(m.minutes)}{m.nudge ? ', if they have not answered' : ''}{m.live ? '' : ' (waits in the lead until you press Send now)'}
              </div>
              <div lang="es">{m.text}</div>
            </div>
          )) : <div style={{ color: 'var(--w-muted)' }}>{silentAnyway || 'The customer gets no message.'}</div>)}
        </div>
      )}
    </Modal>
  )
}

/** Every message the workflows would send for this stage, word for word. */
function messagesAt(to: StageKey, data: any, tracking: string | null) {
  const { lead, jobs } = data
  const facts: Facts = { ...data.facts, stage: to, tracking: !!tracking }
  const texts = library(data.templates)
  const values = valuesFor({ ...lead, tracking_url: tracking }, lead.contacts?.name, data.offer)
  const sent = new Set(jobs.map((j: any) => baseKind(j.kind)))
  return (data.flows as Flow[]).filter((f) => startsAtStage(f, to, facts)).flatMap((f) =>
    preview(f, facts)
      .filter(({ node }: { node: FlowNode }) => isMessage(node.type) && !(node.config.key && sent.has(node.config.key)))
      .map(({ node, minutes }) => ({
        flow: f.id, key: node.key, minutes, live: f.status === 'active', email: node.type === 'email', nudge: !!node.config.nudge,
        text: wordsOf(node, texts, values)?.text ?? '',
      }))
  )
}

const later = (minutes: number) => {
  if (!minutes) return 'now, between 09:00 and 20:00 in Spain'
  const [n, unit] = minutes >= 1440 ? [Math.round(minutes / 1440), 'day'] : minutes >= 60 ? [Math.round(minutes / 60), 'hour'] : [minutes, 'minute']
  return `in ${n} ${unit}${n === 1 ? '' : 's'}`
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-lg px-3 py-2 text-[13px]" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>{children}</div>
)

const missing = (lead: any) => [
  !lead.business_name && 'business name', !lead.segment && 'type of business',
  lead.segment !== 'DIS' && !lead.postal_code && 'postal code', lead.segment !== 'DIS' && !lead.address && 'shipping address',
].filter(Boolean) as string[]
