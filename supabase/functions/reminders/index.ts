// DayList-Erinnerungsdienst (Supabase Edge Function "reminders")
//
// GET                      → liefert den öffentlichen Schlüssel für Push-Nachrichten
// POST mit x-cron-secret   → schickt alle fälligen Erinnerungen, eigene und aus Gruppen (läuft jede Minute per Cron),
//                            dazu die tägliche Erinnerung an offene Aufgaben (Tabelle daily_reminders)
// POST von der App         → schickt eine Test-Nachricht an die Geräte des angemeldeten Kontos
//
// Geheimnisse (Edge Functions → Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CONTACT, CRON_SECRET.
// SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY stellt Supabase selbst bereit.
// Anleitung: anleitung/erinnerungen-einrichten.md

import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

/** Erinnerungen, deren Zeitpunkt bis zu so viele Minuten zurückliegt, werden noch verschickt */
const WINDOW_MINUTES = 15

interface TaskData {
  title?: string
  kind?: string
  plannedDate?: string
  status?: string
  time?: string
  reminder?: number
  remindAt?: string
}

interface Subscription {
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

const env = (name: string) => Deno.env.get(name) ?? ''

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
})

webpush.setVapidDetails(
  env('VAPID_CONTACT').startsWith('mailto:') ? env('VAPID_CONTACT') : `mailto:${env('VAPID_CONTACT')}`,
  env('VAPID_PUBLIC_KEY'),
  env('VAPID_PRIVATE_KEY'),
)

/** Text der Benachrichtigung, zum Beispiel "Arzt anrufen" / "In 30 Minuten, um 14:30 Uhr" */
function message(data: TaskData) {
  const at = `${data.time} Uhr`
  const minutes = data.reminder ?? 0
  let body = `Jetzt, ${at}`
  if (minutes >= 24 * 60) body = `Morgen um ${at}`
  else if (minutes >= 60) body = `In ${minutes / 60} Std., um ${at}`
  else if (minutes > 0) body = `In ${minutes} Minuten, um ${at}`
  return { title: data.title ?? 'DayList', body }
}

/** Schickt eine Nachricht an alle Geräte. Abgemeldete Geräte (404/410) werden aus der Liste gelöscht. */
async function send(subscriptions: Subscription[], payload: { title: string; body: string; tag?: string }) {
  let sent = 0
  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        JSON.stringify(payload),
        { TTL: 60 * 60, urgency: 'high' },
      )
      sent++
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode
      if (status === 404 || status === 410) {
        await admin.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint)
      } else {
        console.error('Push fehlgeschlagen', status, (error as Error).message)
      }
    }
  }
  return sent
}

async function subscriptionsOf(userIds: string[]): Promise<Subscription[]> {
  if (userIds.length === 0) return []
  const { data, error } = await admin
    .from('push_subscriptions')
    .select('user_id, endpoint, p256dh, auth')
    .in('user_id', userIds)
  if (error) throw error
  return data ?? []
}

interface Due {
  user_id: string
  /** Schlüssel für push_sent: Aufgaben-ID, bei Gruppenaufgaben mit "g:" davor */
  key: string
  remind_at: string
  payload: { title: string; body: string; tag: string }
}

/** Fällige eigene Aufgaben (Tabelle tasks, gesichert von der App) */
async function dueTasks(from: Date, now: Date): Promise<Due[]> {
  const { data: rows, error } = await admin
    .from('tasks')
    .select('user_id, id, data')
    .eq('deleted', false)
    .gt('data->>remindAt', from.toISOString())
    .lte('data->>remindAt', now.toISOString())
  if (error) throw error
  return (rows ?? [])
    .filter((row) => (row.data as TaskData | null)?.status === 'open')
    .map((row) => {
      const data = row.data as TaskData
      return { user_id: row.user_id, key: row.id, remind_at: data.remindAt!, payload: { ...message(data), tag: row.id } }
    })
}

/** Fällige Gruppenaufgaben, an die zugeteilte Person, wenn sie Gruppenaufgaben in ihrem Kalender zeigt */
async function dueGroupTasks(from: Date, now: Date): Promise<Due[]> {
  const { data: rows, error } = await admin
    .from('group_tasks')
    .select('id, group_id, title, assignee, time, reminder, remind_at, groups(name)')
    .is('done_at', null)
    .eq('skipped', false)
    .gt('remind_at', from.toISOString())
    .lte('remind_at', now.toISOString())
  if (error) throw error
  if (!rows || rows.length === 0) return []
  const { data: members, error: memberError } = await admin
    .from('group_members')
    .select('group_id, email, user_id, show_in_calendar')
    .in('group_id', [...new Set(rows.map((row) => row.group_id))])
  if (memberError) throw memberError
  const due: Due[] = []
  for (const row of rows) {
    const member = members?.find((m) => m.group_id === row.group_id && m.email === row.assignee)
    if (!member?.user_id || !member.show_in_calendar) continue
    const text = message({ title: row.title, time: row.time ?? undefined, reminder: row.reminder ?? 0 })
    const groupName = (row.groups as { name?: string } | null)?.name
    due.push({
      user_id: member.user_id,
      key: `g:${row.id}`,
      remind_at: row.remind_at,
      payload: { title: text.title, body: groupName ? `${groupName} · ${text.body}` : text.body, tag: `g:${row.id}` },
    })
  }
  return due
}

/** Datum "JJJJ-MM-TT" und Uhrzeit "HH:MM" in einer Zeitzone */
function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` }
}

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

/** Text der täglichen Erinnerung, zum Beispiel "Noch 3 Aufgaben für heute" / "Wäsche, Bad putzen und 1 weitere" */
function dailyMessage(titles: string[]) {
  const title = titles.length === 1 ? 'Noch 1 Aufgabe für heute' : `Noch ${titles.length} Aufgaben für heute`
  const shown = titles.slice(0, 2)
  const rest = titles.length - shown.length
  const body = rest > 0 ? `${shown.join(', ')} und ${rest} weitere` : shown.join(' und ')
  return { title, body }
}

/**
 * Tägliche Erinnerung: Ist bei jemandem die gewählte Uhrzeit erreicht (bis zu WINDOW_MINUTES später)
 * und sind für heute noch Aufgaben offen (auch überfällige), gibt es eine Nachricht. Termine zählen nicht.
 */
async function dueDaily(now: Date): Promise<Due[]> {
  const { data: settings, error } = await admin.from('daily_reminders').select('user_id, time, time_zone').eq('enabled', true)
  if (error) throw error
  const due: Due[] = []
  for (const setting of settings ?? []) {
    let local
    try {
      local = localNow(now, setting.time_zone)
    } catch {
      local = localNow(now, 'Europe/Berlin')
    }
    const late = toMinutes(local.time) - toMinutes(setting.time)
    if (late < 0 || late >= WINDOW_MINUTES) continue
    const { data: rows, error: taskError } = await admin
      .from('tasks')
      .select('data')
      .eq('user_id', setting.user_id)
      .eq('deleted', false)
      .lte('data->>plannedDate', local.date)
    if (taskError) throw taskError
    const open = (rows ?? [])
      .map((row) => row.data as TaskData)
      .filter((data) => data.status === 'open' && data.kind !== 'event' && data.plannedDate)
      .map((data) => data.title ?? '')
    if (open.length === 0) continue
    // Pro Tag nur einmal: Schlüssel "daily", Zeitpunkt = das heutige Datum
    due.push({ user_id: setting.user_id, key: 'daily', remind_at: local.date, payload: { ...dailyMessage(open), tag: 'daily' } })
  }
  return due
}

/** Fällige Erinnerungen suchen und jede nur einmal verschicken (Tabelle push_sent) */
async function sendDueReminders() {
  const now = new Date()
  const from = new Date(now.getTime() - WINDOW_MINUTES * 60 * 1000)
  // Gruppen sind optional: fehlt die Tabelle noch, gibt es nur eigene Erinnerungen
  const groupDue = await dueGroupTasks(from, now).catch((error) => {
    console.error('Gruppenaufgaben nicht lesbar', error.message)
    return [] as Due[]
  })
  // Die tägliche Erinnerung ist optional: ohne Tabelle daily_reminders fällt sie weg
  const dailyDue = await dueDaily(now).catch((error) => {
    console.error('Tägliche Erinnerung nicht lesbar', error.message)
    return [] as Due[]
  })
  const due = [...(await dueTasks(from, now)), ...groupDue, ...dailyDue]
  if (due.length === 0) return { due: 0, sent: 0 }

  // Nur Erinnerungen, die noch nicht verschickt wurden: neue Zeilen kommen zurück, vorhandene nicht
  const { data: fresh, error: markError } = await admin
    .from('push_sent')
    .upsert(
      due.map((item) => ({ user_id: item.user_id, task_id: item.key, remind_at: item.remind_at })),
      { onConflict: 'user_id,task_id,remind_at', ignoreDuplicates: true },
    )
    .select('user_id, task_id')
  if (markError) throw markError

  const subscriptions = await subscriptionsOf([...new Set((fresh ?? []).map((row) => row.user_id))])
  let sent = 0
  for (const { user_id, task_id } of fresh ?? []) {
    const item = due.find((candidate) => candidate.user_id === user_id && candidate.key === task_id)
    if (!item) continue
    const devices = subscriptions.filter((subscription) => subscription.user_id === user_id)
    sent += await send(devices, item.payload)
  }

  // Alte Einträge aufräumen
  await admin.from('push_sent').delete().lt('sent_at', new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString())
  return { due: fresh?.length ?? 0, sent }
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    if (request.method === 'GET') return json({ publicKey: env('VAPID_PUBLIC_KEY') })

    if (request.method !== 'POST') return json({ error: 'Methode nicht erlaubt' }, 405)

    const cronSecret = env('CRON_SECRET')
    if (cronSecret && request.headers.get('x-cron-secret') === cronSecret) {
      return json(await sendDueReminders())
    }

    // Test-Nachricht: nur für das angemeldete Konto
    const token = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: auth } = token ? await admin.auth.getUser(token) : { data: { user: null } }
    if (!auth.user) return json({ error: 'Nicht angemeldet' }, 401)
    const sent = await send(await subscriptionsOf([auth.user.id]), {
      title: 'DayList',
      body: 'Test: So sehen deine Erinnerungen aus.',
      tag: 'test',
    })
    return json({ sent })
  } catch (error) {
    console.error(error)
    return json({ error: (error as Error).message }, 500)
  }
})
