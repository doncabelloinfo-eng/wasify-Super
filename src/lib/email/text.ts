/** Pure text work for email: no network, no database. */

const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/

export function cleanEmail(input: string | null | undefined): string | null {
  const raw = (input ?? '').trim()
  const address = (raw.match(/<([^<>]+)>\s*$/)?.[1] ?? raw).trim().toLowerCase()
  return address.length <= 254 && EMAIL.test(address) ? address : null
}

/** "Ana Ruiz <ana@x.es>" → "Ana Ruiz". Null when there is only an address. */
export function displayName(input: string | null | undefined): string | null {
  const name = (input ?? '').match(/^(.*?)<[^<>]+>\s*$/)?.[1]?.replace(/^["'\s]+|["'\s]+$/g, '').trim()
  return name && !name.includes('@') ? name.slice(0, 80) : null
}

export function replySubject(subject: string | null | undefined): string {
  const s = (subject ?? '').trim()
  if (!s) return ''
  return /^(re|rv|aw)\s*:/i.test(s) ? s : `Re: ${s}`
}

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", euro: '€', hellip: '…', ndash: '–', mdash: '—',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', iquest: '¿', iexcl: '¡',
}

/** Some mail programs put HTML in the text part. An address in <angle brackets> stays. */
export const withoutTags = (text: string) => text.replace(/<\/?(?:a|b|br|div|em|font|h[1-6]|i|img|li|ol|p|span|strong|table|tbody|td|th|tr|u|ul)(?:\s[^<>]*)?\/?>/gi, ' ')

export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<(blockquote|div)\b[^>]*(gmail_quote|type=["']?cite|yahoo_quoted)[^>]*>[\s\S]*$/i, '')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|h[1-6]|li|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_m, n) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => codePoint(parseInt(n, 16)))
    .replace(/&(\w+);/g, (m, name) => ENTITIES[name] ?? m)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ')

/** Where the message we are answering starts: everything below is a copy. */
const QUOTE_STARTS = [
  /^\s*(El|On|Am|Le|Il)\b.{4,200}\b(escribió|wrote|schrieb|a écrit|ha scritto)\s*:\s*$/im,
  // Long Gmail headers wrap onto a second line.
  /^\s*(El|On)\b[^\n]{4,200}\n[^\n]{0,200}\b(escribió|wrote)\s*:\s*$/im,
  /^\s*-{2,}\s*(Original Message|Mensaje original|Mensaje reenviado|Forwarded message)\s*-{2,}/im,
  // Zoho: "---- On Sun, 27 Dec 2026 … wrote ----"
  /^\s*-{2,}\s*(El|On|Am|Le|Il)\b[^\n]{4,250}(\n[^\n]{0,200})?(escribió|wrote|schrieb|a écrit|ha scritto)\s*:?\s*-{2,}\s*$/im,
  /^\s*_{10,}\s*$/m,
  /^\s*\*?(De|From)\s*:\*?\s.+\n\s*\*?(Enviado|Fecha|Sent|Date)( el)?\s*:/im,
  /^\s*>.*$/m,
]

/** What the person wrote, without the copy of our own email underneath. */
export function newPartOf(text: string): string {
  const full = text.replace(/\r\n?/g, '\n').trim()
  let cut = full.length
  for (const pattern of QUOTE_STARTS) {
    const at = full.match(pattern)?.index
    if (at !== undefined && at < cut) cut = at
  }
  const fresh = full.slice(0, cut).replace(/\n{3,}/g, '\n\n').trim()
  // A reply written under the quote would otherwise come out empty.
  return fresh || full
}

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The same words as HTML: paragraphs and links, nothing a filter dislikes. */
export function textToHtml(text: string, footer?: { note: string; link: string; label: string }): string {
  const link = (v: string) =>
    escapeHtml(v).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}" style="color:#16803c">${url}</a>`)
  const body = text.trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${link(p).replace(/\n/g, '<br>')}</p>`).join('')
  const foot = footer
    ? `<p style="margin:22px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280">${escapeHtml(footer.note)} <a href="${escapeHtml(footer.link)}" style="color:#6b7280">${escapeHtml(footer.label)}</a></p>`
    : ''
  return `<!doctype html><html lang="es"><body style="margin:0;padding:20px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111827"><div style="max-width:560px">${body}${foot}</div></body></html>`
}

/** Out-of-office notes, bounces and newsletters are not an answer. */
export function isAutomatic(headers: Record<string, string>, from: string): boolean {
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '').toLowerCase()]))
  if (h['auto-submitted'] && h['auto-submitted'] !== 'no') return true
  if (h['x-autoreply'] || h['x-autorespond'] || h['x-auto-response-suppress'] === 'all') return true
  if (['bulk', 'auto_reply', 'junk', 'list'].includes(h.precedence)) return true
  if (h['list-unsubscribe'] || h['list-id']) return true
  return /^(mailer-daemon|postmaster|no-?reply|noreply)/i.test(from)
}

/**
 * The part of an email where "BAJA" can be a request. Company signatures carry
 * legal text such as "para darse de baja…", so only a short first line counts.
 */
export function stopLine(subject: string | null | undefined, body: string): string {
  const s = (subject ?? '').trim()
  if (/^(baja|stop|unsubscribe|cancelar suscripción)[.!]?$/i.test(s)) return s
  const first = body.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return first.length <= 80 ? first : ''
}
