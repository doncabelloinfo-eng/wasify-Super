/** One line of a connection check: a green tick, or a problem and what to do about it. */
export type Check = {
  key: string
  label: string
  /** 'todo' is not wrong, only not done yet. */
  state: 'ok' | 'problem' | 'todo'
  detail: string
  fix?: string
}

export const ok = (key: string, label: string, detail: string): Check => ({ key, label, state: 'ok', detail })
export const problem = (key: string, label: string, detail: string, fix: string): Check => ({ key, label, state: 'problem', detail, fix })
export const todo = (key: string, label: string, detail: string, fix?: string): Check => ({ key, label, state: 'todo', detail, ...(fix ? { fix } : {}) })

/** PostgREST's answer when the code is newer than the database. */
export const isMissingColumn = (error: { code?: string } | null | undefined) => String(error?.code) === 'PGRST204' || String(error?.code) === '42703'
export const DATABASE_BEHIND = 'The database is missing the columns this needs. Run the latest script from supabase/schema.sql in Supabase first.'
