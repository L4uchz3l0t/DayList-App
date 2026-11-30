import { getSupabase } from './supabaseClient'

/*
  Tägliche Erinnerung: einmal am Tag zur gewählten Uhrzeit eine Nachricht, wenn für heute noch Aufgaben offen sind.
  Die Einstellung liegt in der Cloud (Tabelle daily_reminders, supabase/daily-reminder.sql),
  denn der Erinnerungsdienst verschickt die Nachricht, auch wenn die App geschlossen ist.
*/

export interface DailyReminder {
  enabled: boolean
  /** "HH:MM" in der Zeitzone des Geräts */
  time: string
}

export const DEFAULT_DAILY_REMINDER: DailyReminder = { enabled: false, time: '19:00' }

/** Die Tabelle fehlt noch in Supabase: dann muss supabase/daily-reminder.sql einmal ausgeführt werden */
export class DailyReminderSetupError extends Error {}

async function client() {
  const supabase = await getSupabase()
  if (!supabase) throw new Error('Cloud nicht eingerichtet')
  return supabase
}

function check(error: { code?: string; message: string } | null) {
  if (!error) return
  // 42P01 = Tabelle gibt es nicht, PGRST205 = PostgREST kennt sie nicht
  if (error.code === '42P01' || error.code === 'PGRST205') throw new DailyReminderSetupError(error.message)
  throw error
}

export async function loadDailyReminder(): Promise<DailyReminder> {
  const { data, error } = await (await client()).from('daily_reminders').select('enabled, time').maybeSingle()
  check(error)
  return data ? { enabled: data.enabled, time: data.time } : DEFAULT_DAILY_REMINDER
}

export async function saveDailyReminder(value: DailyReminder): Promise<void> {
  const { error } = await (await client())
    .from('daily_reminders')
    .upsert(
      {
        enabled: value.enabled,
        time: value.time,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    )
  check(error)
}
