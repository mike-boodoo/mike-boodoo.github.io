-- The DAW agent (/studio/): run in the Supabase SQL editor after schema.sql. Safe to run again.
--
--   daw_projects : one row per uploaded project. Only its owner can see or change it.
--   daw-projects : the private storage bucket with each version of the file, in a folder
--                  named after its owner's account id. Only the owner can reach it.
--   daw_turns    : how many times each account asked the agent today. Nobody reads or
--                  writes it directly.

-- ---------------------------------------------------------------- projects
create table if not exists public.daw_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  format text not null check (format in ('ableton', 'reaper')),
  -- Goes up by one with each change, so two devices can't overwrite each other.
  rev integer not null default 0,
  versions jsonb not null check (jsonb_typeof(versions) = 'array' and jsonb_array_length(versions) between 1 and 50 and pg_column_size(versions) < 100000),
  chat jsonb not null default '[]' check (jsonb_typeof(chat) = 'array' and pg_column_size(chat) < 200000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists daw_projects_user on public.daw_projects (user_id, updated_at desc);
alter table public.daw_projects enable row level security;
drop policy if exists "own daw projects" on public.daw_projects;
create policy "own daw projects" on public.daw_projects for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function public.daw_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists daw_projects_touch on public.daw_projects;
create trigger daw_projects_touch before update on public.daw_projects for each row execute function public.daw_touch();

-- ---------------------------------------------------------------- files
insert into storage.buckets (id, name, public, file_size_limit)
values ('daw-projects', 'daw-projects', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- Up to 200 files (versions included) per account.
create or replace function public.daw_has_room() returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) < 200 from storage.objects
  where bucket_id = 'daw-projects' and (storage.foldername(name))[1] = auth.uid()::text;
$$;
revoke all on function public.daw_has_room() from public, anon;
grant execute on function public.daw_has_room() to authenticated;

drop policy if exists "read own daw files" on storage.objects;
create policy "read own daw files" on storage.objects for select to authenticated
  using (bucket_id = 'daw-projects' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "add own daw files" on storage.objects;
create policy "add own daw files" on storage.objects for insert to authenticated
  with check (bucket_id = 'daw-projects' and (storage.foldername(name))[1] = auth.uid()::text and public.daw_has_room());
drop policy if exists "delete own daw files" on storage.objects;
create policy "delete own daw files" on storage.objects for delete to authenticated
  using (bucket_id = 'daw-projects' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------- the agent's daily limit
-- Each turn costs the site's owner money, so there is a limit per account and one for the
-- whole site. Change the two numbers here and run this again.
create table if not exists public.daw_turns (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  turns integer not null default 0,
  primary key (user_id, day)
);
alter table public.daw_turns enable row level security;

create or replace function public.daw_take_turn() returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  per_account constant integer := 30;
  whole_site constant integer := 500;
  today date := (now() at time zone 'utc')::date;
begin
  if auth.uid() is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtext('daw_take_turn'));
  if (select coalesce(sum(turns), 0) from public.daw_turns where day = today) >= whole_site
     or (select coalesce(sum(turns), 0) from public.daw_turns where day = today and user_id = auth.uid()) >= per_account then
    return false;
  end if;
  insert into public.daw_turns (user_id, day, turns) values (auth.uid(), today, 1)
  on conflict (user_id, day) do update set turns = public.daw_turns.turns + 1;
  return true;
end $$;
revoke all on function public.daw_take_turn() from public, anon;
grant execute on function public.daw_take_turn() to authenticated;
