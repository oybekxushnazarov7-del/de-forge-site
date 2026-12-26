-- DE Forge: Supabase setup. Run this ONCE in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again.

create table if not exists public.forge_progress (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  task_id    text        not null,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, task_id)
);

alter table public.forge_progress enable row level security;

-- Every signed-in person can read and write only their own rows.
drop policy if exists "forge_progress_select_own" on public.forge_progress;
drop policy if exists "forge_progress_insert_own" on public.forge_progress;
drop policy if exists "forge_progress_update_own" on public.forge_progress;
drop policy if exists "forge_progress_delete_own" on public.forge_progress;

create policy "forge_progress_select_own" on public.forge_progress
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "forge_progress_insert_own" on public.forge_progress
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "forge_progress_update_own" on public.forge_progress
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "forge_progress_delete_own" on public.forge_progress
  for delete to authenticated using ((select auth.uid()) = user_id);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.forge_progress to authenticated;
revoke all on public.forge_progress from anon;

-- Quick check: this should return 0 rows and no error.
select count(*) as rows_in_forge_progress from public.forge_progress;
