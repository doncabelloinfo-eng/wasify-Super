/** The app's own short texts, put in words for the team's screens. */

const KIND: Record<string, string> = {
  audio: 'Voice message', voice: 'Voice message', image: 'Photo', video: 'Video', document: 'File', sticker: 'Sticker',
  location: 'Location', contacts: 'Contact card', reaction: 'Reaction', order: 'Order', unsupported: 'Message WhatsApp could not show',
}

/** "[audio]" is how a message without words is stored; people read "Voice message". */
export function previewText(text: string | null | undefined): string {
  const t = (text ?? '').trim()
  const kind = t.match(/^\[(\w+)\]$/)?.[1]
  return kind ? KIND[kind] ?? 'Message' : t
}
