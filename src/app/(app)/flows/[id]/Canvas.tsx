'use client'

import { useEffect, useRef, useState } from 'react'
import { IconPlus } from '@/components/icons'
import { describeRule, describeTrigger, exitsOf, type FlowNode, type Issue, type TriggerConfig } from '@/lib/workflows/model'
import { DotMenu, StepIcon } from '../parts'

/** A place where a step can be put in. Null: before the first one. */
export type Place = { from: string; exit: string } | null
export type Picked = { kind: 'trigger' } | { kind: 'add'; at: Place } | { kind: 'step'; key: string } | null

const WIDTH = 264
const MARGIN = 40
const LINE = 'var(--w-flow-line)'

type Props = {
  trigger: { type: string; config: TriggerConfig }
  nodes: FlowNode[]
  picked: Picked
  issues: Issue[]
  /** How many leads stand at each step now. */
  standing: Record<string, number>
  titleOf: (n: FlowNode) => string
  lineOf: (n: FlowNode) => string
  tagName: (id: string) => string
  onPick: (p: Picked) => void
  onRemove: (key: string) => void
  onCopy: (key: string) => void
}

export function Canvas(props: Props) {
  const { trigger, nodes, picked, issues, tagName, onPick } = props
  const view = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)

  const centre = () => { const el = view.current; if (el) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2 }
  /** As large as fits in the width, but not so small that nobody can read it. */
  const fit = (smallest: number) => setZoom((z) => {
    const el = view.current!
    const wide = (el.scrollWidth - MARGIN * 2) / z
    return Math.min(1, Math.max(smallest, Math.floor(((el.clientWidth - MARGIN) / wide) * 20) / 20))
  })
  useEffect(() => fit(0.75), [])
  useEffect(centre, [zoom])

  // The panel takes a third of the screen: keep in sight what it is about.
  const at = picked?.kind === 'step' ? picked.key : ''
  useEffect(() => {
    if (at) view.current?.querySelector(`[data-step="${at}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [at])

  /** Hold the background and move it, as on a map. A finger scrolls by itself. */
  function grab(e: React.PointerEvent) {
    if (e.pointerType !== 'mouse' || e.button !== 0 || (e.target as HTMLElement).closest('button, a, [data-step]')) return
    const el = view.current!
    const from = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
    const move = (m: PointerEvent) => { el.scrollLeft = from.left - (m.clientX - from.x); el.scrollTop = from.top - (m.clientY - from.y) }
    const drop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', drop) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', drop)
  }

  const wrong = issues.find((i) => i.key === null && i.message !== 'Add a first step')
  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <div ref={view} onPointerDown={grab} className="h-full cursor-grab overflow-auto active:cursor-grabbing" style={{ background: 'var(--w-canvas)', backgroundImage: 'radial-gradient(var(--w-flow-dot) 1px, transparent 1px)', backgroundSize: '18px 18px' }}>
        <div className="flex min-h-full w-max min-w-full justify-center px-10 pb-28 pt-8">
          <div className="flex flex-col items-center" style={{ zoom }}>
            <button
              data-step onClick={() => onPick({ kind: 'trigger' })} className="flex cursor-pointer items-center gap-3 rounded-xl p-3 text-left"
              style={{ width: WIDTH, background: 'var(--w-card)', border: trigger.type === 'none' ? '1.5px dashed #2563eb' : `1.5px solid ${picked?.kind === 'trigger' ? '#2563eb' : 'var(--w-border)'}`, boxShadow: 'var(--w-shadow)', color: 'var(--w-text)' }}
            >
              {trigger.type === 'none' ? (
                <span className="flex w-full items-center justify-center gap-1.5 py-1 text-[13px] font-semibold" style={{ color: 'var(--w-info-text)' }}><IconPlus size={14} /> Add new trigger</span>
              ) : (
                <>
                  <StepIcon type="trigger" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] font-semibold uppercase tracking-[.04em]" style={{ color: 'var(--w-muted)' }}>Trigger</span>
                    <span className="block text-[13px] font-semibold leading-snug">{describeTrigger(trigger.type, trigger.config)}</span>
                    {(trigger.config.rules ?? []).map((r, i) => <span key={i} className="block text-[12px] leading-snug" style={{ color: 'var(--w-muted)' }}>{i ? 'and ' : 'only if '}{lower(describeRule(r, tagName))}</span>)}
                  </span>
                </>
              )}
            </button>
            {wrong && <span className="mt-1 text-[11.5px] font-medium" style={{ color: 'var(--w-amber-text)' }}>{wrong.message}</span>}
            <Line {...props} at={null} next={nodes[0]?.key} />
          </div>
        </div>
      </div>
      <div className="absolute bottom-3 left-3 flex items-center overflow-hidden rounded-lg border text-[13px]" style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)', boxShadow: 'var(--w-shadow)' }}>
        <ZoomButton label="Zoom out" onClick={() => setZoom((z) => Math.max(0.3, Math.round((z - 0.1) * 10) / 10))}>−</ZoomButton>
        <button onClick={() => { setZoom(1); centre() }} title="Back to 100%" className="w-[52px] cursor-pointer border-0 bg-transparent text-[12px]" style={{ color: 'var(--w-muted)' }}>{Math.round(zoom * 100)}%</button>
        <ZoomButton label="Zoom in" onClick={() => setZoom((z) => Math.min(1.4, Math.round((z + 0.1) * 10) / 10))}>+</ZoomButton>
        <button onClick={() => { fit(0.3); centre() }} title="Show the whole width" className="cursor-pointer border-0 bg-transparent px-3 py-1.5 text-[12px] font-semibold" style={{ color: 'var(--w-text)', borderLeft: '1px solid var(--w-border)' }}>Fit</button>
      </div>
    </div>
  )
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const ZoomButton = ({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) => (
  <button aria-label={label} onClick={onClick} className="w-9 cursor-pointer border-0 bg-transparent py-1.5 text-[16px] font-semibold" style={{ color: 'var(--w-text)' }}>{children}</button>
)

/** From here down: a plus, a step, a plus, and so on until the end or a fork. */
function Line(props: Props & { at: Place; next: string | undefined }) {
  const out: React.ReactNode[] = []
  let at = props.at
  let key = props.next
  for (let i = 0; i < 200; i++) {
    const node = key ? props.nodes.find((n) => n.key === key) : undefined
    out.push(<Plus key={`plus-${i}`} at={at} picked={props.picked} last={!node} onPick={props.onPick} />)
    if (!node) {
      if (props.nodes.length) out.push(<span key="end" className="rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-[.04em]" style={{ background: 'var(--w-border)', color: 'var(--w-muted)' }}>End</span>)
      break
    }
    out.push(<StepCard key={node.key} {...props} node={node} />)
    const exits = exitsOf(node)
    if (!exits.length) break
    if (exits.length > 1) {
      out.push(<div key="stub" className="h-4 w-[2px]" style={{ background: LINE }} />)
      out.push(
        <div key="fork" className="flex items-start">
          {exits.map((e, n) => (
            <div key={e.id} className="relative flex flex-col items-center px-3">
              <div className="absolute top-0 h-[2px]" style={{ background: LINE, left: n === 0 ? '50%' : 0, right: n === exits.length - 1 ? '50%' : 0 }} />
              <div className="h-4 w-[2px]" style={{ background: LINE }} />
              <button data-step onClick={() => props.onPick({ kind: 'step', key: node.key })} className="max-w-[230px] cursor-pointer rounded-full border px-3 py-1 text-[12px] font-semibold" style={{ background: 'var(--w-card)', borderColor: LINE, color: 'var(--w-text)', minHeight: 28 }}>{e.label}</button>
              <Line {...props} at={{ from: node.key, exit: e.id }} next={e.next} />
            </div>
          ))}
        </div>
      )
      break
    }
    at = { from: node.key, exit: exits[0].id }
    key = exits[0].next
  }
  return <>{out}</>
}

function Plus({ at, picked, last, onPick }: { at: Place; picked: Picked; last: boolean; onPick: (p: Picked) => void }) {
  const on = picked?.kind === 'add' && picked.at?.from === at?.from && picked.at?.exit === at?.exit
  return (
    <div className="flex flex-col items-center">
      <div className="h-4 w-[2px]" style={{ background: LINE }} />
      <button
        aria-label="Add a step here" onClick={() => onPick({ kind: 'add', at })} className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border p-0"
        style={{ background: on ? '#2563eb' : 'var(--w-card)', borderColor: on ? '#2563eb' : LINE, color: on ? '#fff' : 'var(--w-muted)', minHeight: 24 }}
      >
        <IconPlus size={13} />
      </button>
      <div className="w-[2px]" style={{ background: LINE, height: last ? 10 : 16 }} />
    </div>
  )
}

function StepCard({ node, picked, issues, standing, titleOf, lineOf, onPick, onRemove, onCopy }: Props & { node: FlowNode }) {
  const on = picked?.kind === 'step' && picked.key === node.key
  const wrong = issues.find((i) => i.key === node.key)
  const here = standing[node.key] ?? 0
  const line = lineOf(node)
  return (
    <div
      data-step={node.key} role="button" tabIndex={0} aria-pressed={on} onClick={() => onPick({ kind: 'step', key: node.key })}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onPick({ kind: 'step', key: node.key }) } }}
      className="relative flex cursor-pointer items-start gap-3 rounded-xl p-3"
      style={{ width: WIDTH, scrollMargin: 24, background: 'var(--w-card)', border: `1.5px solid ${on ? '#2563eb' : wrong ? 'var(--w-amber)' : 'var(--w-border)'}`, boxShadow: 'var(--w-shadow)' }}
    >
      {here > 0 && <span title={`${here} ${here === 1 ? 'lead is' : 'leads are'} at this step now`} className="absolute -top-2.5 left-3 rounded-full px-2 py-[1px] text-[11px] font-bold text-white" style={{ background: '#2563eb' }}>{here}</span>}
      <StepIcon type={node.type} />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold leading-snug">{titleOf(node)}</span>
        {line && <span className="line-clamp-2 text-[12px] leading-snug" style={{ color: 'var(--w-muted)' }}>{line}</span>}
        {wrong && <span className="mt-0.5 block text-[11.5px] font-medium leading-snug" style={{ color: 'var(--w-amber-text)' }}>{wrong.message}</span>}
      </span>
      <DotMenu label={`Options of ${titleOf(node)}`} items={[
        { label: 'Edit', run: () => onPick({ kind: 'step', key: node.key }) },
        ...(node.type === 'if' || node.type === 'buttons' ? [] : [{ label: 'Copy below', run: () => onCopy(node.key) }]),
        { label: 'Delete', run: () => onRemove(node.key), danger: true },
      ]} />
    </div>
  )
}
