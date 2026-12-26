'use client'

import { useEffect, useState } from 'react'
import { isTeamTemplate, templateFields, templateTitle } from '@/lib/b2b/facts'
import { Button, Modal, Pill } from '@/components/ui'
import type { MessageTemplate } from '@/lib/types'
import type { Conv } from './types'

export function TemplatePickerModal({
  open,
  onClose,
  conversation,
  templates,
  onSend,
}: {
  open: boolean
  onClose: () => void
  conversation: Conv | null
  templates: MessageTemplate[]
  onSend: (name: string, language: string, variables: string[], headerImage?: string) => void
}) {
  const [picked, setPicked] = useState<MessageTemplate | null>(null)
  const [vars, setVars] = useState<string[]>([])
  const [headerImage, setHeaderImage] = useState('')

  const approved = templates.filter((t) => t.status === 'APPROVED' && !isTeamTemplate(t.name))

  useEffect(() => {
    if (!open) {
      setPicked(null)
      setVars([])
      setHeaderImage('')
    }
  }, [open])

  const fieldsOf = (t: MessageTemplate) => templateFields(t.name, conversation?.lead ?? null, conversation?.contacts?.name)
  const fields = picked ? fieldsOf(picked) : null
  const varCount = picked ? countVariables(picked.body_text ?? '') : 0
  const hasImageHeader = ((picked as any)?.header_type ?? 'none') === 'image'

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={picked ? templateTitle(picked.name) : 'Choose a template'}
      width={560}
      footer={
        picked ? (
          <>
            <Button onClick={() => setPicked(null)}>Back</Button>
            <Button
              variant="primary"
              onClick={() => onSend(picked.name, picked.language, vars.slice(0, varCount), headerImage.trim())}
              disabled={
                vars.slice(0, varCount).some((v) => !v?.trim()) || (hasImageHeader && !headerImage.trim())
              }
            >
              Send template
            </Button>
          </>
        ) : null
      }
    >
      {approved.length === 0 && (
        <div className="py-6 text-center text-[13px]" style={{ color: 'var(--w-muted)' }}>
          Meta has not approved a template yet. Send them for approval on the Templates screen, then press Sync there.
        </div>
      )}

      {!picked &&
        approved.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setPicked(t)
              const known = fieldsOf(t)
              setVars(Array.from({ length: countVariables(t.body_text ?? '') }, (_, i) => known?.[i]?.value ?? ''))
              setHeaderImage((t as any).header_media_url || (t as any).sample_values?.header_url || '')
            }}
            className="mb-1.5 block w-full cursor-pointer rounded-lg border p-3 text-left"
            style={{ background: 'var(--w-card2)', borderColor: 'var(--w-border)', color: 'var(--w-text)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold">{templateTitle(t.name)}</span>
              <Pill tone="gray">{t.language}</Pill>
            </div>
            <div className="mt-1 line-clamp-2 text-[12px]" style={{ color: 'var(--w-muted)' }}>
              {t.body_text}
            </div>
          </button>
        ))}

      {picked && (
        <>
          <div
            className="mb-3 overflow-hidden rounded-lg text-[13px] leading-relaxed"
            style={{ background: 'var(--w-bubble-out)', color: 'var(--w-bubble-text)' }}
          >
            {hasImageHeader && headerImage.trim() && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={headerImage} alt="" className="w-full object-cover" style={{ maxHeight: 140 }} />
            )}
            <div className="p-3">
              {(picked.body_text ?? '').replace(/\{\{(\d+)\}\}/g, (_m, n) => vars[Number(n) - 1] || `{{${n}}}`)}
            </div>
          </div>

          {hasImageHeader && (
            <label className="mb-2 block">
              <span className="mb-1 block text-[12px] font-medium">Header image URL</span>
              <input
                value={headerImage}
                onChange={(e) => setHeaderImage(e.target.value)}
                placeholder="https://cdn.shopify.com/…/photo.jpg"
                className="w-full rounded-lg border px-3 py-2 text-[13px] outline-none"
                style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
              />
              <span className="mt-1 block text-[11px]" style={{ color: 'var(--w-muted)' }}>
                This template has an image header — the customer receives this image above the text.
              </span>
            </label>
          )}
          {Array.from({ length: varCount }).map((_, i) => (
            <label key={i} className="mb-2 block">
              <span className="mb-1 block text-[12px] font-medium">{fields?.[i]?.label ?? `Text ${i + 1}, shown as {{${i + 1}}} above`}</span>
              <input
                value={vars[i] ?? ''}
                onChange={(e) => setVars((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
                className="w-full rounded-lg border px-3 py-2 text-[13px] outline-none"
                style={{ background: 'var(--w-card)', borderColor: 'var(--w-border)' }}
              />
            </label>
          ))}
          {varCount === 0 && (
            <div className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
              Nothing to fill in. This is exactly what they receive.
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

function countVariables(body: string) {
  const found = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))
  return found.length ? Math.max(...found) : 0
}
