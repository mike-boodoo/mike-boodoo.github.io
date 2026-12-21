-- Nanofax accounts and marketplace: run once in the Supabase SQL editor.
--
-- Everything the site's anon key can do is decided here by row-level security:
--   profiles  : everyone can read names; you can change only your own.
--   engineers : published listings are public; you write only your own listing.
--   requests  : only the artist and the engineer on a request can see it. The artist
--               creates it; either side can update it, but nobody can move it to
--               other people, and only the allowed status changes go through.
--   messages  : only the two people on the request can read or write them.

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Someone' check (char_length(display_name) between 1 and 80),
  avatar_url text,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "names are public" on public.profiles for select using (true);
create policy "edit own profile" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

-- A profile for each new account, named from Google.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1), 'Someone'), 80),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- engineers
create table if not exists public.engineers (
  id uuid primary key references public.profiles (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  headline text check (char_length(headline) <= 140),
  bio text check (char_length(bio) <= 4000),
  location text check (char_length(location) <= 80),
  services text[] not null default '{}' check (services <@ array['mixing', 'mastering', 'mix_master', 'stem_mastering', 'vocal_production']),
  genres text[] not null default '{}' check (cardinality(genres) <= 20),
  daws text[] not null default '{}' check (cardinality(daws) <= 20),
  price_mix integer check (price_mix >= 0),
  price_master integer check (price_master >= 0),
  turnaround_days integer check (turnaround_days between 1 and 120),
  links text[] not null default '{}' check (cardinality(links) <= 10),
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.engineers enable row level security;
create policy "published listings are public" on public.engineers for select using (published or auth.uid() = id);
create policy "create own listing" on public.engineers for insert with check (auth.uid() = id);
create policy "edit own listing" on public.engineers for update using (auth.uid() = id) with check (auth.uid() = id);
create policy "delete own listing" on public.engineers for delete using (auth.uid() = id);

-- ---------------------------------------------------------------- requests
create table if not exists public.requests (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references public.profiles (id) on delete cascade,
  engineer_id uuid not null references public.engineers (id) on delete cascade,
  song_title text not null check (char_length(song_title) between 1 and 120),
  service text not null check (service in ('mixing', 'mastering', 'mix_master', 'stem_mastering', 'vocal_production')),
  notes text check (char_length(notes) <= 4000),
  reference_url text check (reference_url ~* '^https?://' and char_length(reference_url) <= 500),
  budget integer check (budget >= 0),
  -- A farwire short code (or invite link) for the session the two meet in.
  session_code text check (char_length(session_code) <= 300),
  delivery_url text check (delivery_url ~* '^https?://' and char_length(delivery_url) <= 500),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'in_progress', 'delivered', 'completed', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (artist_id <> engineer_id)
);
create index if not exists requests_artist on public.requests (artist_id);
create index if not exists requests_engineer on public.requests (engineer_id);
alter table public.requests enable row level security;
create policy "parties read requests" on public.requests for select using (auth.uid() in (artist_id, engineer_id));
create policy "artists create requests" on public.requests for insert
  with check (auth.uid() = artist_id and status = 'pending');
create policy "parties update requests" on public.requests for update
  using (auth.uid() in (artist_id, engineer_id)) with check (auth.uid() in (artist_id, engineer_id));

-- Who may move a request where. Everything else about a request is fixed once sent,
-- except the session code and the delivery link.
create or replace function public.guard_request_update() returns trigger
language plpgsql as $$
declare
  me uuid := auth.uid();
begin
  if new.artist_id <> old.artist_id or new.engineer_id <> old.engineer_id
     or new.song_title <> old.song_title or new.service <> old.service
     or new.notes is distinct from old.notes or new.reference_url is distinct from old.reference_url
     or new.budget is distinct from old.budget or new.created_at <> old.created_at then
    raise exception 'only the status, session code and delivery link can change';
  end if;
  if new.delivery_url is distinct from old.delivery_url and me <> old.engineer_id then
    raise exception 'only the engineer can set the delivery link';
  end if;
  if new.status <> old.status then
    if not (
      (me = old.engineer_id and (old.status, new.status) in (
        ('pending', 'accepted'), ('pending', 'declined'), ('accepted', 'in_progress'),
        ('accepted', 'delivered'), ('in_progress', 'delivered'))) or
      (me = old.artist_id and (old.status, new.status) in (
        ('pending', 'cancelled'), ('accepted', 'cancelled'), ('delivered', 'completed')))
    ) then
      raise exception 'that status change is not allowed';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists requests_guard on public.requests;
create trigger requests_guard before update on public.requests for each row execute function public.guard_request_update();

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists engineers_touch on public.engineers;
create trigger engineers_touch before update on public.engineers for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- messages
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.requests (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists messages_request on public.messages (request_id, created_at);
alter table public.messages enable row level security;
create policy "parties read messages" on public.messages for select using (
  exists (select 1 from public.requests r where r.id = request_id and auth.uid() in (r.artist_id, r.engineer_id)));
create policy "parties write messages" on public.messages for insert with check (
  auth.uid() = author_id
  and exists (select 1 from public.requests r where r.id = request_id and auth.uid() in (r.artist_id, r.engineer_id)));

-- ---------------------------------------------------------------- farwire plugin: sign-in
-- The plugin signs in through /link/: the page leaves Supabase's code here under a hash of
-- the plugin's one-off state, and the plugin takes it (once, within 15 minutes) and swaps it
-- for a session with the PKCE verifier only it has. No one reads the table directly.
create extension if not exists pgcrypto with schema extensions;
create table if not exists public.plugin_links (
  state_hash text primary key,
  code text not null,
  created_at timestamptz not null default now()
);
alter table public.plugin_links enable row level security;

create or replace function public.link_plugin(state text, code text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if char_length(state) not between 20 and 100 or char_length(code) not between 8 and 500 then
    raise exception 'not a farwire sign-in';
  end if;
  delete from plugin_links where created_at < now() - interval '15 minutes';
  insert into plugin_links (state_hash, code) values (encode(digest(state, 'sha256'), 'hex'), code)
  on conflict (state_hash) do nothing;
end $$;

create or replace function public.take_plugin_code(state text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare found text;
begin
  delete from plugin_links
  where state_hash = encode(digest(state, 'sha256'), 'hex') and created_at > now() - interval '15 minutes'
  returning code into found;
  return found;
end $$;
revoke all on function public.link_plugin(text, text) from public;
revoke all on function public.take_plugin_code(text) from public;
grant execute on function public.link_plugin(text, text) to anon, authenticated;
grant execute on function public.take_plugin_code(text) to anon, authenticated;

-- ---------------------------------------------------------------- farwire plans
-- Subscriptions from the store (Lemon Squeezy), written only by farwire's relay with the
-- service role key when the store calls its webhook. A checkout started from the plugin
-- carries the account's id; otherwise the email links it.
create table if not exists public.subscriptions (
  id text primary key,
  user_id uuid references auth.users (id) on delete set null,
  user_email text,
  status text not null,
  variant_id bigint,
  store_id bigint,
  renews_at timestamptz,
  ends_at timestamptz,
  updated_at timestamptz
);
create index if not exists subscriptions_user on public.subscriptions (user_id);
create index if not exists subscriptions_email on public.subscriptions (user_email);
alter table public.subscriptions enable row level security;
create policy "read own subscriptions" on public.subscriptions for select using (
  auth.uid() = user_id or lower(auth.jwt() ->> 'email') = user_email);

-- ------------------------------------------------------- farwire licenses: computers
-- Which computers each license is used on (a license is `u:<account id>` or
-- `k:<hash of a license key>`; a computer is a hash of its own id, never the id itself),
-- so one license works on only a few computers at once. Written and read only by farwire's
-- relay with the service role key: no policies, so nobody else can see or change them.
create table if not exists public.devices (
  account text not null,
  machine text not null,
  last_seen timestamptz not null default now(),
  primary key (account, machine)
);
alter table public.devices enable row level security;

-- Which account had each computer's free month: one free month per computer, whichever
-- account asks. Only farwire's relay reads and writes it.
create table if not exists public.trials (
  machine text primary key,
  account text not null,
  started timestamptz not null default now()
);
alter table public.trials enable row level security;

-- --------------------------------------------------- farwire licenses: paused access
-- Access farwire paused: a license (`u:<account id>`, `k:<hash of a license key>`) or a
-- computer (`m:<hash of its id>`). farwire's relay refuses it, closes its sessions within a
-- minute, and the plugin locks and sends its person to /claim/, where signing in restores
-- it (claim_access). A paused account is restored only by signing in to that account; a
-- row with claimable = false can't be restored from the site at all.
--
-- To pause an account by its email:
--   insert into public.revocations (target, reason)
--   select 'u:' || id, 'We need you to sign in again.' from auth.users where email = 'someone@example.com'
--   on conflict (target) do update set reason = excluded.reason, claimable = true,
--     created = now(), restored_at = null, restored_by = null;
-- A computer's id is in public.devices (machine), as 'm:' || machine.
create table if not exists public.revocations (
  target text primary key,
  reason text not null default '',
  claimable boolean not null default true,
  created timestamptz not null default now(),
  restored_at timestamptz,
  restored_by uuid references auth.users (id) on delete set null
);
alter table public.revocations enable row level security;
drop policy if exists "read own revocations" on public.revocations;
create policy "read own revocations" on public.revocations for select using (target = 'u:' || auth.uid()::text);

create or replace function public.claim_access(p_target text) returns text
language plpgsql security definer set search_path = public as $$
declare
  r public.revocations;
begin
  if auth.uid() is null then
    raise exception 'sign in first';
  end if;
  select * into r from public.revocations where target = p_target and restored_at is null;
  if not found then
    return 'nothing to restore';
  end if;
  if p_target like 'u:%' and p_target <> 'u:' || auth.uid()::text then
    raise exception 'sign in with the account farwire is signed in with';
  end if;
  if not r.claimable then
    raise exception 'this can''t be restored from the site: contact farwire';
  end if;
  update public.revocations set restored_at = now(), restored_by = auth.uid() where target = p_target;
  return 'restored';
end $$;
revoke all on function public.claim_access(text) from public;
grant execute on function public.claim_access(text) to authenticated;
