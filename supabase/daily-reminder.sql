-- DayList: tägliche Erinnerung an offene Aufgaben
-- Einmal im Supabase-Dashboard unter "SQL Editor" einfügen und auf "Run" klicken.
-- Danach die Edge Function "reminders" mit dem neuen Code neu deployen.

create table if not exists public.daily_reminders (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  enabled boolean not null default false,
  -- Uhrzeit "HH:MM" in der Zeitzone des Geräts
  time text not null default '19:00' check (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  time_zone text not null default 'Europe/Berlin',
  updated_at timestamptz not null default now()
);

alter table public.daily_reminders enable row level security;

drop policy if exists "Eigene Erinnerung lesen" on public.daily_reminders;
create policy "Eigene Erinnerung lesen" on public.daily_reminders
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Eigene Erinnerung anlegen" on public.daily_reminders;
create policy "Eigene Erinnerung anlegen" on public.daily_reminders
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Eigene Erinnerung ändern" on public.daily_reminders;
create policy "Eigene Erinnerung ändern" on public.daily_reminders
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
