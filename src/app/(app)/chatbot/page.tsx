'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Button, Card, CardTitle, EmptyState, ErrorState, Input, Modal, Page, PageHeader, Pill, Select,
  Table, TableSkeleton, Td, Th, Textarea, Toggle, ToastProvider, num, relTime, useAsk, useToast,
} from '@/components/ui'
import { IconPlus, IconSend, IconTrash } from '@/components/icons'
import { contactLabel } from '@/lib/phone'

export default function ChatbotPage() {
  return (
    <ToastProvider>
      <ChatbotScreen />
    </ToastProvider>
  )
}

function ChatbotScreen() {
  const toast = useToast()
  const ask = useAsk()
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [ruleModal, setRuleModal] = useState<any>(null)
  const [faqModal, setFaqModal] = useState<any>(null)

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/chatbot', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setData(json)
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function patchConfig(patch: any) {
    const next = { ...config, ...patch }
    const alone = (c: any) => c?.ai_enabled && c.ai_mode && c.ai_mode !== 'draft'
    if (alone(next) && (!alone(config) || patch.ai_mode) && (await ask({
      title: 'Let the AI answer by itself?',
      body: `From now on it sends its WhatsApp answers to ${next.ai_mode === 'full' ? 'everybody who writes' : 'new leads, until their business is verified'}. You see them only after they were sent. In email it keeps writing drafts for you.`,
      yes: 'Yes, let it answer', danger: true,
    })) === null) return
    setData((d: any) => ({ ...d, config: { ...d.config, ...patch } }))
    const res = await fetch('/api/chatbot', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => null)
    if (res?.ok) toast('Saved')
    else {
      toast((await res?.json().catch(() => null))?.error ?? 'Could not save. Try again.', 'red')
      load()
    }
  }

  async function remove(kind: 'rules' | 'faqs', id: string, what: string) {
    if ((await ask({ title: kind === 'rules' ? 'Delete this rule?' : 'Delete this answer?', body: what, yes: 'Delete', danger: true })) === null) return
    const res = await fetch(`/api/chatbot/${kind}?id=${id}`, { method: 'DELETE' }).catch(() => null)
    if (res?.ok) toast('Deleted')
    else toast('Could not delete it. Try again.', 'red')
    load()
  }

  const config = data?.config

  return (
    <Page>
      <PageHeader
        title="Chatbot & AI Agent"
        subtitle="Keyword rules, knowledge base and automatic replies"
      />

      {error && (
        <div className="mb-4">
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      {!data ? (
        <TableSkeleton rows={6} cols={4} />
      ) : (
        <>
          {/* master switches */}
          <Card className="mb-4">
            <div className="flex flex-wrap items-center gap-6">
              <Toggle
                checked={config?.rules_enabled ?? true}
                onChange={(v) => patchConfig({ rules_enabled: v })}
                label="Keyword auto-reply rules"
                sub="Fixed answers to words you choose"
              />
              <Toggle
                checked={config?.faq_enabled ?? true}
                onChange={(v) => patchConfig({ faq_enabled: v })}
                label="FAQ knowledge base"
                sub="Answers to questions people often ask"
              />
              <Toggle
                checked={config?.business_hours_only ?? false}
                onChange={(v) => patchConfig({ business_hours_only: v })}
                label="Business hours only"
                sub="Set your hours in Settings"
              />
            </div>
            <div
              className="mt-3 border-t pt-3 text-[12px] leading-relaxed"
              style={{ borderColor: 'var(--w-border)', color: 'var(--w-muted)' }}
            >
              The bot never replies when a conversation is assigned to an agent, and never outside the 24-hour
              window — both are checked before every send.
            </div>
          </Card>

          <div data-r="grid" className="mb-4 grid gap-3.5" style={{ gridTemplateColumns: '1.4fr 1fr' }}>
            {/* rules */}
            <Card padding={0}>
              <div className="px-5 pb-1 pt-5">
                <CardTitle
                  title="Keyword auto-reply rules"
                  sub="Checked in priority order — the first match wins"
                  right={
                    <Button size="sm" variant="primary" onClick={() => setRuleModal({})}>
                      <IconPlus size={12} /> Rule
                    </Button>
                  }
                />
              </div>

              {data.rules.length === 0 ? (
                <EmptyState
                  title="No rules yet"
                  body='Add a rule like "envío, envio, shipping" → "Enviamos en 24-48h a toda España."'
                  action={
                    <Button variant="primary" onClick={() => setRuleModal({})}>
                      Add your first rule
                    </Button>
                  }
                />
              ) : (
                <Table minWidth={520}>
                  <thead>
                    <tr>
                      <Th>Keywords</Th>
                      <Th>Reply</Th>
                      <Th align="right">Hits</Th>
                      <Th>Status</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.rules.map((r: any) => (
                      <tr key={r.id} className="cursor-pointer" onClick={() => setRuleModal(r)}>
                        <Td>
                          <span className="flex flex-wrap gap-1">
                            {(r.keywords ?? []).slice(0, 4).map((k: string) => (
                              <span
                                key={k}
                                className="rounded px-1.5 py-px text-[11px] font-semibold"
                                style={{ background: 'var(--w-greentint)', color: 'var(--w-green-text)' }}
                              >
                                {k}
                              </span>
                            ))}
                          </span>
                        </Td>
                        <Td style={{ color: 'var(--w-muted)', fontSize: 12 }}>
                          {r.reply_text.slice(0, 60)}
                          {r.reply_text.length > 60 ? '…' : ''}
                        </Td>
                        <Td align="right">{num(r.hit_count)}</Td>
                        <Td>
                          <Pill tone={r.is_active ? 'green' : 'gray'}>{r.is_active ? 'Active' : 'Off'}</Pill>
                        </Td>
                        <Td align="right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              remove('rules', r.id, (r.keywords ?? []).join(', '))
                            }}
                            aria-label="Delete this rule"
                            className="cursor-pointer border-0 bg-transparent p-1"
                            style={{ color: 'var(--w-muted)' }}
                          >
                            <IconTrash size={13} />
                          </button>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>

            {/* simulator */}
            <Simulator />
          </div>

          {/* FAQ */}
          <Card padding={0} className="mb-4">
            <div className="px-5 pb-1 pt-5">
              <CardTitle
                title="FAQ knowledge base"
                sub="Answers when a message clearly asks this, and stays silent when it is not sure"
                right={
                  <Button size="sm" variant="primary" onClick={() => setFaqModal({})}>
                    <IconPlus size={12} /> Entry
                  </Button>
                }
              />
            </div>

            {data.faqs.length === 0 ? (
              <EmptyState
                title="No FAQ entries"
                body="Add the questions customers ask most. The bot only answers when the match is confident — a wrong answer is worse than no answer."
                action={
                  <Button variant="primary" onClick={() => setFaqModal({})}>
                    Add an entry
                  </Button>
                }
              />
            ) : (
              <Table minWidth={640}>
                <thead>
                  <tr>
                    <Th>Question</Th>
                    <Th>Answer</Th>
                    <Th>Languages</Th>
                    <Th align="right">Used</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {data.faqs.map((f: any) => (
                    <tr key={f.id} className="cursor-pointer" onClick={() => setFaqModal(f)}>
                      <Td className="font-medium">{f.question}</Td>
                      <Td style={{ color: 'var(--w-muted)', fontSize: 12 }}>
                        {f.answer.slice(0, 70)}
                        {f.answer.length > 70 ? '…' : ''}
                      </Td>
                      <Td>{(f.languages ?? []).join(', ')}</Td>
                      <Td align="right">{num(f.used_count)}×</Td>
                      <Td align="right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            remove('faqs', f.id, f.question)
                          }}
                          aria-label="Delete this answer"
                          className="cursor-pointer border-0 bg-transparent p-1"
                          style={{ color: 'var(--w-muted)' }}
                        >
                          <IconTrash size={13} />
                        </button>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <ClaudeCredit ai={data.ai} />
          <VoiceNotes voice={data.voice} />

          {/* AI agent */}
          <Card>
            <CardTitle
              title="AI agent"
              sub={`Reads the whole chat before every reply. Model: ${data.ai.model}`}
              right={!data.ai.key ? <Pill tone="amber">Key missing</Pill> : !config?.ai_enabled ? <Pill>Off</Pill> : (config.ai_mode ?? 'draft') === 'draft' ? <Pill tone="green">Writes drafts</Pill> : <Pill tone="amber">Answers by itself</Pill>}
            />
            {!data.ai.key && (
              <div className="mb-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
                Add ANTHROPIC_API_KEY in Vercel and redeploy to switch it on.
              </div>
            )}
            <div className="flex flex-wrap items-end gap-6">
              <Toggle
                checked={config?.ai_enabled ?? false}
                disabled={!data.ai.key && !config?.ai_enabled}
                onChange={(v) => patchConfig({ ai_enabled: v })}
                label="Answer with AI"
                sub="Takes over from the rules and FAQ matching above. It uses the FAQs as knowledge"
              />
              <Select
                className="w-[330px]"
                label="How much it may do"
                value={config?.ai_mode ?? 'draft'}
                onChange={(e) => patchConfig({ ai_mode: e.target.value })}
              >
                <option value="draft">Write drafts, I send every reply</option>
                <option value="first_contact">Answer new leads, drafts after verification</option>
                <option value="full">Answer every chat</option>
              </Select>
            </div>
            <div className="mt-4">
              <Textarea
                label="Extra instructions"
                rows={3}
                defaultValue={config?.ai_persona ?? ''}
                placeholder="For example: this week kits leave on Thursday."
                hint="Saved when you click outside the box. The offer, the limits and the handover rules are fixed and cannot be changed from here."
                onBlur={(e) => e.target.value !== (config?.ai_persona ?? '') && patchConfig({ ai_persona: e.target.value })}
              />
            </div>

            {data.ai.key && <KeyTest />}

            {data.handoffs.length > 0 && (
              <>
                <div
                  className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-[.05em]"
                  style={{ color: 'var(--w-muted)' }}
                >
                  Handed over to a person
                </div>
                {data.handoffs.map((h: any) => (
                  <div key={h.id} className="py-1 text-[12.5px]">
                    {contactLabel(h.contacts)} — {h.reason ?? 'handed to a human'}{' '}
                    <span style={{ color: 'var(--w-muted)' }}>{relTime(h.created_at)}</span>
                  </div>
                ))}
              </>
            )}
          </Card>
        </>
      )}

      {ruleModal && (
        <RuleModal
          rule={ruleModal}
          onClose={() => setRuleModal(null)}
          onSaved={() => {
            setRuleModal(null)
            load()
            toast('Rule saved')
          }}
        />
      )}

      {faqModal && (
        <FaqModal
          faq={faqModal}
          onClose={() => setFaqModal(null)}
          onSaved={() => {
            setFaqModal(null)
            load()
            toast('FAQ saved')
          }}
        />
      )}
    </Page>
  )
}

/* ------------------------------------------------------------------ */

const usd = (n: number) => `$${n.toFixed(2)}`

/** The Claude credit that comes every month: what this app has used of it. */
function ClaudeCredit({ ai }: { ai: any }) {
  const toast = useToast()
  const [credit, setCredit] = useState<any>(ai.credit)
  if (!credit) return null
  const used = Math.min(100, (credit.spent / credit.credit) * 100)
  const out = credit.refused || credit.left <= 0
  const low = !out && credit.left < credit.credit * 0.2

  async function save(patch: any) {
    const res = await fetch('/api/chatbot', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }).catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok || !json?.credit) return toast(json?.error ?? 'Could not save. Try again.', 'red')
    setCredit(json.credit)
    toast('Saved')
  }
  const changed = (key: 'ai_credit' | 'ai_credit_day', now: number) => (e: any) => {
    if (e.target.value && Number(e.target.value) !== now) save({ [key]: Number(e.target.value) })
  }

  return (
    <Card className="mb-4">
      <CardTitle
        title="Claude credit"
        sub="What the AI agent, summaries, writing and photo checks cost"
        right={out ? <Pill tone="red">Credit used up</Pill> : low ? <Pill tone="red">Little credit left</Pill> : <Pill tone="green">{usd(credit.left)} left</Pill>}
      />
      <div className="h-2 overflow-hidden rounded-full" style={{ background: 'var(--w-border)' }}>
        <div className="h-full rounded-full" style={{ width: `${used}%`, background: out || low ? 'var(--w-error-text)' : 'var(--w-btn)' }} />
      </div>
      <dl className="m-0 mt-3 flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]">
        {[
          ['Left', usd(Math.max(0, credit.left))], ['Used', `${usd(credit.spent)} of ${usd(credit.credit)}`], ['Requests', num(credit.calls)],
          ['Next credit', new Date(credit.renews).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })],
        ].map(([name, value]) => (
          <div key={name}>
            <dt style={{ color: 'var(--w-muted)' }}>{name}</dt>
            <dd className="m-0 text-[15px] font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {credit.refused && (
        <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>
          Claude refused a request because the account has no credit, although this app used only {usd(credit.spent)}. Something else uses the same account, or the monthly credit is not linked to it yet.
        </div>
      )}
      {credit.unpriced > 0 && (
        <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>
          The price of {ai.model} is not known here, so {num(credit.unpriced)} requests are missing from this figure.
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        <Input key={`credit-${credit.credit}`} className="w-[150px]" label="Credit per month ($)" type="number" min={1} defaultValue={credit.credit} onBlur={changed('ai_credit', credit.credit)} />
        <Input key={`day-${credit.day}`} className="w-[150px]" label="Day it comes (1 to 31)" type="number" min={1} max={31} defaultValue={credit.day} onBlur={changed('ai_credit_day', credit.day)} />
      </div>
      <div className="mt-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
        Counted by this app at Anthropic&apos;s prices. What is left does not carry over to the next month. You get an alert when a fifth is left. The exact balance is in the{' '}
        <a href="https://platform.claude.com/spending/billing" target="_blank" rel="noreferrer" className="font-semibold underline">Claude Console</a>.
      </div>
    </Card>
  )
}

/** What writes voice notes down, and how much of it is left. */
function VoiceNotes({ voice }: { voice: any }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [checked, setChecked] = useState<any>(null)
  const report = checked?.report ?? voice.report
  const usedUp = checked?.test.ok ? report?.credit != null && report.credit <= 0 : voice.used_up
  const low = report?.credit != null && report.credit < voice.low

  async function check() {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/voice/credit', { method: 'POST' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json) throw new Error(json?.error ?? 'The check did not finish. Try again.')
      setChecked(json)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="mb-4">
      <CardTitle
        title="Voice notes"
        sub={`Written down by ${voice.service}, model ${voice.model}`}
        right={!voice.key ? <Pill tone="amber">Key missing</Pill> : usedUp ? <Pill tone="red">Credit used up</Pill> : low ? <Pill tone="red">Little credit left</Pill> : <Pill tone="green">On</Pill>}
      />
      {!voice.key ? (
        <div className="text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
          Add {voice.key_name} in Vercel and redeploy. Until then every voice note comes to you.
        </div>
      ) : (
        <>
          <dl className="m-0 flex flex-wrap gap-x-8 gap-y-2 text-[12.5px]">
            <div>
              <dt style={{ color: 'var(--w-muted)' }}>Credit left</dt>
              <dd className="m-0 text-[15px] font-semibold">{report?.credit != null ? `$${report.credit.toFixed(2)}` : 'Not known'}</dd>
            </div>
            <div>
              <dt style={{ color: 'var(--w-muted)' }}>Used this month</dt>
              <dd className="m-0 text-[15px] font-semibold">{report?.minutes != null ? `${num(report.minutes)} min` : 'Not known'}</dd>
            </div>
          </dl>
          <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
            {report?.credit == null && report && !report.error
              ? 'This key may not see the credit. A key with the Admin role can.'
              : `You get an alert below $${voice.low}.`}
            {report && ` Checked ${relTime(report.at)}.`}
          </div>
          {report?.error && <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>{report.error}</div>}
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <Button size="sm" onClick={check} disabled={busy}>{busy ? 'Checking…' : 'Check now'}</Button>
            {checked && (checked.test.ok
              ? <Pill tone="green">Works</Pill>
              : <span className="text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>{checked.test.error}</span>)}
          </div>
        </>
      )}
      {error && <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>{error}</div>}
      <div className="mt-3 text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
        The recording is deleted once it is written down. Notes over 2 minutes, and ones that cannot be read, come to you with the recording.
      </div>
    </Card>
  )
}

/** Asks Claude four things about an invented salon. Nobody receives anything. */
function KeyTest() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<Array<{ name: string; ok: boolean; asked: string; answer: string; ms: number }>>([])

  async function run() {
    setBusy(true)
    setError('')
    setResults([])
    try {
      const res = await fetch('/api/chatbot/key-test', { method: 'POST' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json) throw new Error(json?.error ?? 'The test did not finish. Try again.')
      setResults(json.results)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-4">
      <Button size="sm" onClick={run} disabled={busy}>
        {busy ? 'Asking Claude…' : 'Test the Claude key'}
      </Button>
      <span className="ml-2.5 text-[12px]" style={{ color: 'var(--w-muted)' }}>
        Uses an invented salon. Nobody receives anything.
      </span>
      {error && <div className="mt-2 text-[12.5px]" style={{ color: 'var(--w-error-text)' }}>{error}</div>}
      {results.map((r) => (
        <div key={r.name} className="mt-3 text-[12.5px]">
          <div className="flex items-center gap-2 font-semibold">
            {r.name} <Pill tone={r.ok ? 'green' : 'amber'}>{r.ok ? `Works, ${(r.ms / 1000).toFixed(1)} s` : 'Failed'}</Pill>
          </div>
          <div style={{ color: 'var(--w-muted)' }}>{r.asked}</div>
          <div className="whitespace-pre-line">{r.answer}</div>
        </div>
      ))}
    </div>
  )
}

function Simulator() {
  const [text, setText] = useState('')
  const [result, setResult] = useState<any>(null)
  const [busy, setBusy] = useState(false)

  async function run() {
    if (!text.trim()) return
    setBusy(true)
    try {
      const res = await fetch('/api/chatbot/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      setResult(await res.json())
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardTitle title="Try it" sub="Nothing is sent. You see what the bot would answer" />

      <div className="w-chat-canvas mb-3 rounded-xl p-3" style={{ minHeight: 150 }}>
        {text && (
          <div className="mb-2 flex justify-start">
            <div
              className="wbubin max-w-[85%] rounded-[10px] px-2.5 py-1.5 text-[13px]"
              style={{ background: 'var(--w-bubble-in)', color: 'var(--w-bubble-text)' }}
            >
              {text}
            </div>
          </div>
        )}

        {result &&
          (result.reply ? (
            <div className="flex justify-end">
              <div
                className="wbubout max-w-[85%] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                style={{ background: 'var(--w-bubble-out)', color: 'var(--w-bubble-text)' }}
              >
                {result.reply}
              </div>
            </div>
          ) : (
            <div className="py-4 text-center text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
              No confident match — the bot would stay silent and leave this for an agent.
            </div>
          ))}

        {!text && !result && (
          <div className="py-8 text-center text-[12.5px]" style={{ color: 'var(--w-muted)' }}>
            Type a customer message below.
          </div>
        )}
      </div>

      <div className="flex gap-1.5">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && run()}
          placeholder="¿Cuánto tarda el envío?"
          className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-[13px] outline-none"
          style={{ background: 'var(--w-canvas)', borderColor: 'var(--w-border)' }}
        />
        <Button variant="primary" loading={busy} onClick={run} disabled={!text.trim()}>
          <IconSend size={14} />
        </Button>
      </div>

      {result && (
        <div className="mt-2 text-[11.5px]" style={{ color: 'var(--w-muted)' }}>
          {result.matched === 'rule' && (
            <>
              Matched a <b>keyword rule</b> on {result.keywords?.join(', ')}
            </>
          )}
          {result.matched === 'faq' && (
            <>
              Matched the <b>FAQ</b> &quot;{result.question}&quot; with a score of {result.score}
            </>
          )}
          {result.matched === 'none' && <>No rule or FAQ matched.</>}
        </div>
      )}
    </Card>
  )
}

function RuleModal({ rule, onClose, onSaved }: { rule: any; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    id: rule.id,
    keywords: (rule.keywords ?? []).join(', '),
    match_type: rule.match_type ?? 'contains',
    reply_text: rule.reply_text ?? '',
    priority: rule.priority ?? 0,
    is_active: rule.is_active ?? true,
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/chatbot/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          keywords: form.keywords.split(',').map((k: string) => k.trim()).filter(Boolean),
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error)
        return
      }
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={rule.id ? 'Edit rule' : 'New keyword rule'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save rule
          </Button>
        </>
      }
    >
      <Input
        label="Keywords (comma separated)"
        value={form.keywords}
        onChange={(e) => setForm({ ...form, keywords: e.target.value })}
        placeholder="envio, envío, shipping, cuando llega"
        hint="Matching ignores accents and case, and only matches whole words."
        className="mb-3"
      />
      <div className="mb-3 grid gap-3" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <Select
          label="Match type"
          value={form.match_type}
          onChange={(e) => setForm({ ...form, match_type: e.target.value })}
        >
          <option value="contains">Contains the word</option>
          <option value="exact">Exact message</option>
          <option value="starts_with">Starts with</option>
          <option value="regex">Regular expression</option>
        </Select>
        <Input
          label="Priority"
          type="number"
          value={String(form.priority)}
          onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })}
          hint="Higher runs first"
        />
      </div>
      <Textarea
        label="Reply"
        value={form.reply_text}
        rows={3}
        onChange={(e) => setForm({ ...form, reply_text: e.target.value })}
        placeholder="Enviamos en 24-48h a toda España. Envío gratis desde 50 €."
      />
      <div className="mt-3">
        <Toggle checked={form.is_active} onChange={(v) => setForm({ ...form, is_active: v })} label="Active" />
      </div>
      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}

function FaqModal({ faq, onClose, onSaved }: { faq: any; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    id: faq.id,
    question: faq.question ?? '',
    answer: faq.answer ?? '',
    keywords: (faq.keywords ?? []).join(', '),
    languages: faq.languages ?? ['es'],
    is_active: faq.is_active ?? true,
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/chatbot/faqs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          keywords: form.keywords.split(',').map((k: string) => k.trim()).filter(Boolean),
        }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error)
        return
      }
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={faq.id ? 'Edit FAQ entry' : 'New FAQ entry'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save entry
          </Button>
        </>
      }
    >
      <Input
        label="Question"
        value={form.question}
        onChange={(e) => setForm({ ...form, question: e.target.value })}
        placeholder="¿Cuánto tarda el envío?"
        className="mb-3"
      />
      <Textarea
        label="Answer"
        value={form.answer}
        rows={3}
        onChange={(e) => setForm({ ...form, answer: e.target.value })}
        className="mb-3"
      />
      <Input
        label="Extra keywords (optional, comma separated)"
        value={form.keywords}
        onChange={(e) => setForm({ ...form, keywords: e.target.value })}
        placeholder="entrega, plazo, delivery"
        hint="Improves matching for phrasings the question itself does not contain."
      />
      {error && (
        <div className="mt-3 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--w-errortint)', color: 'var(--w-error-text)' }}>
          {error}
        </div>
      )}
    </Modal>
  )
}
