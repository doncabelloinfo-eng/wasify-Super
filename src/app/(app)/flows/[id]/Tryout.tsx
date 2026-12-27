'use client'

import { useState } from 'react'
import { Modal, Select } from '@/components/ui'
import { SEGMENT_LABEL, stageDef, type Segment, type StageKey } from '@/lib/b2b/facts'
import { KIT_RULE_LABEL, kitRule } from '@/lib/b2b/offer'
import { describeTrigger, exitsOf, isMessage, matches, preview, waitLabel, type Facts, type Flow } from '@/lib/workflows/model'
import { Bubble, type Shared } from './Panel'
import { StepIcon } from '../parts'

/** Walk an invented lead through the steps. Nothing is saved and nobody is messaged. */
export function Tryout({ flow, shared, textOf, onClose }: { flow: Flow; shared: Shared; textOf: (n: Flow['nodes'][number]) => string; onClose: () => void }) {
  const [segment, setSegment] = useState<Segment>('SAL')
  const [account, setAccount] = useState<Facts['account']>(flow.trigger_type === 'account_open' ? 'open' : 'requested')
  const [zone, setZone] = useState('free')
  const stage: StageKey = flow.trigger_config.stage ?? (flow.trigger_type === 'order_paid' ? 'activo' : flow.trigger_type === 'account_open' ? 'kit_recibido' : 'nuevo')
  const rule = kitRule(shared.offer, segment)
  const facts: Facts = { segment, kit: rule, stage, replied: false, account, zone, source: 'meta_form', tracking: true, tags: [] }
  const starts = matches(flow.trigger_config.rules, facts)
  const steps = starts ? preview(flow, facts).filter((s) => !['goto', 'end'].includes(s.node.type)) : []

  return (
    <Modal open onClose={onClose} title="Test workflow" width={620}>
      <div className="flex flex-col gap-4 text-[13px]">
        <p className="m-0" style={{ color: 'var(--w-muted)' }}>See what an invented lead would get. Nothing is sent. The lead never answers here, so every reminder shows.</p>
        <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          <Select label="Type of business" value={segment} onChange={(e) => setSegment(e.target.value as Segment)}>
            {Object.entries(SEGMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Select label="Wholesale account" value={account} onChange={(e) => setAccount(e.target.value as Facts['account'])}>
            <option value="none">Not asked for</option><option value="requested">Waiting for approval</option><option value="open">Open</option>
          </Select>
          <Select label="Area on the map" value={zone} onChange={(e) => setZone(e.target.value)}>
            <option value="free">Free</option><option value="taken">Taken</option>
          </Select>
        </div>
        <div>
          <b>{describeTrigger(flow.trigger_type, flow.trigger_config)}</b>
          <span style={{ color: 'var(--w-muted)' }}> · {rule ? KIT_RULE_LABEL[rule] : ''}</span>
        </div>
        {!starts && <div className="rounded-lg px-3 py-2.5" style={{ background: 'var(--w-ambertint)', color: 'var(--w-amber-text)' }}>This workflow does not start for them: they do not fit “Only if”.</div>}
        {starts && !steps.length && <div style={{ color: 'var(--w-muted)' }}>Nothing happens for them.</div>}
        {steps.map((s, i) => (
          <div key={i} className="flex gap-3">
            <StepIcon type={s.node.type} size={28} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <b>{shared.titleOf(s.node)}</b>
                <span className="text-[12px]" style={{ color: 'var(--w-muted)' }}>{after(s.minutes)}{s.node.config.nudge ? ', if they have not answered' : ''}</span>
              </div>
              {isMessage(s.node.type) ? <div className="mt-1.5"><Bubble text={textOf(s.node)} /></div>
                : <div style={{ color: 'var(--w-muted)' }}>
                    {s.node.type === 'wait' && waitLabel(s.node.config)}
                    {s.node.type === 'if' && exitsOf(s.node).find((e) => e.id === s.branch)?.label}
                    {s.node.type === 'stage' && s.node.config.stage && stageDef(s.node.config.stage).name}
                    {s.node.type === 'notify' && s.node.config.text}
                  </div>}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  )
}

const after = (m: number) => (!m ? 'at once' : m >= 1440 ? `after ${Math.round((m / 1440) * 10) / 10} ${m === 1440 ? 'day' : 'days'}` : m >= 60 ? `after ${Math.round(m / 60)} ${m < 90 ? 'hour' : 'hours'}` : `after ${m} minutes`)
