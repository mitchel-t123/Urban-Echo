-- Venue checklist progress, one row per person per event.
-- Run once in the Supabase dashboard: SQL Editor, paste, Run.
-- Crew can create and edit only their own rows. The owner can read every row.

create table if not exists public.checklist_runs (
  id           uuid primary key,
  user_id      text not null,
  user_name    text not null,
  user_email   text,
  school       text not null,
  checklist    text not null default 'general',
  event_date   date not null,
  started_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  finished_at  timestamptz,
  state        jsonb not null default '{}'::jsonb
);

create index if not exists checklist_runs_user_idx on public.checklist_runs (user_id, updated_at desc);

alter table public.checklist_runs enable row level security;

drop policy if exists "own rows: read"   on public.checklist_runs;
drop policy if exists "own rows: add"    on public.checklist_runs;
drop policy if exists "own rows: edit"   on public.checklist_runs;
drop policy if exists "owner: read all"  on public.checklist_runs;

create policy "own rows: read" on public.checklist_runs
  for select to authenticated using (user_id = (auth.jwt() ->> 'sub'));
create policy "own rows: add" on public.checklist_runs
  for insert to authenticated with check (user_id = (auth.jwt() ->> 'sub'));
create policy "own rows: edit" on public.checklist_runs
  for update to authenticated
  using (user_id = (auth.jwt() ->> 'sub')) with check (user_id = (auth.jwt() ->> 'sub'));
-- Needs the "email" claim in the Clerk "supabase" JWT template. Harmless if it is missing.
create policy "owner: read all" on public.checklist_runs
  for select to authenticated using ((auth.jwt() ->> 'email') = 'mitchel@urbanecho.com.au');

grant select, insert, update on public.checklist_runs to authenticated;
