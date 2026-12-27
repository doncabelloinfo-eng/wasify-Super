import type { StageKey } from '@/lib/b2b/facts'
import type { VoiceNote } from '@/lib/ai/voice'

export type Channel = 'whatsapp' | 'email'

export type Conv = {
  id: string
  contact_id: string
  status: string
  assigned_to: string | null
  labels: string[]
  last_message_text: string | null
  last_message_at: string | null
  last_inbound_at: string | null
  unread_count: number
  email_last_text: string | null
  email_last_at: string | null
  email_unread: number
  /** What the team has to do here: answer, look at an AI draft, or verify the business. */
  needs: 'person' | 'draft' | 'verify' | null
  lead: { id: string; business_name: string | null; stage: StageKey } | null
  contacts: {
    id: string
    name: string | null
    phone: string
    email: string | null
    rfm_segment: string | null
    locale: string | null
    opt_in_status: string | null
    is_blocked: boolean
  } | null
}

export type Msg = {
  id: string
  conversation_id: string
  sender_type: string
  sender_name: string | null
  content_type: string
  content: string | null
  media_url: string | null
  media_mime: string | null
  media_filename: string | null
  message_id: string | null
  template_name: string | null
  channel?: Channel | null
  automation?: string | null
  email_subject?: string | null
  email_meta?: { from?: string; to?: string; full?: string; auto?: boolean } | null
  status: string
  error_message: string | null
  is_internal_note: boolean
  voice?: VoiceNote | null
  created_at: string
}

export type QuickReply = { id: string; shortcut: string; body: string }
