import { boxUse, rehearseForm, type ConsentBox, type FormQuestion } from '@/lib/b2b/form'
import { graphFetch } from '@/lib/whatsapp/graph'

/** The lead forms of a Page, and what is inside one of them. */

export type LeadForm = { id: string; name: string; status: string }

export async function listForms(pageId: string, pageToken: string): Promise<{ ok: true; forms: LeadForm[] } | { ok: false; error: string }> {
  const res = await graphFetch<{ data: LeadForm[] }>(`${pageId}/leadgen_forms`, pageToken, { query: { fields: 'id,name,status', limit: '100' } })
  return res.ok ? { ok: true, forms: res.data.data ?? [] } : { ok: false, error: res.error.message }
}

export type ReadForm = { id: string; name: string; boxes: ConsentBox[]; answers: ReturnType<typeof rehearseForm>['answers']; missing: string[] }

/** The checkbox keys are Meta's own: they are read here and never made up. */
export async function readForm(formId: string, pageToken: string): Promise<{ ok: true; form: ReadForm } | { ok: false; error: string }> {
  const res = await graphFetch<any>(formId, pageToken, {
    query: { fields: 'id,name,questions,legal_content{custom_disclaimer{checkboxes{key,text,is_required}}}' },
  })
  if (!res.ok) return { ok: false, error: res.error.message }
  const list = res.data.legal_content?.custom_disclaimer?.checkboxes
  const boxes = ((Array.isArray(list) ? list : list?.data) ?? [])
    .filter((b: any) => b?.key)
    .map((b: any): ConsentBox => {
      const box = { key: String(b.key), text: String(b.text ?? '').trim(), required: b.is_required === true }
      return { ...box, use: boxUse(box.text, box.required) }
    })
  return { ok: true, form: { id: String(res.data.id), name: String(res.data.name ?? formId), boxes, ...rehearseForm((res.data.questions ?? []) as FormQuestion[]) } }
}
