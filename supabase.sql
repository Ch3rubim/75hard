-- 75 Hard tracker: database setup for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run again: it replaces the functions and keeps existing data.
--
-- How access works: the web page can only call the functions at the bottom.
-- Nobody can read or change the tables directly. Signing in with the 4-digit PIN
-- gives that phone a long random key, and every change needs that key. Wrong PINs
-- lock new sign-ins (15 minutes after 8 wrong tries, doubling each time after that,
-- up to a day) but never sign out a phone that's already in.

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;

-- ---------- tables ----------

create table if not exists public.people (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(trim(name)) between 1 and 40),
  birthday   text check (birthday is null or birthday ~ '^\d{2}-\d{2}$'),  -- MM-DD
  diet       text not null default '' check (char_length(diet) <= 2000),
  mods       text not null default '' check (char_length(mods) <= 2000),
  encourage  text not null default '' check (char_length(encourage) <= 2000),
  reading    text not null default '' check (char_length(reading) <= 300),
  created_at timestamptz not null default now()
);
-- Personal extra rules, one per line (e.g. "No social media").
alter table public.people add column if not exists extras text not null default '';
create unique index if not exists people_name_unique on public.people (lower(trim(name)));

create table if not exists public.pins (
  person_id    uuid primary key references public.people on delete cascade,
  pin_hash     text not null,
  failed       int  not null default 0,
  locked_until timestamptz
);

create table if not exists public.checkins (
  person_id  uuid not null references public.people on delete cascade,
  day        date not null,
  created_at timestamptz not null default now(),
  primary key (person_id, day)
);

-- A restart marks the day someone missed. Their count starts again the day after.
create table if not exists public.resets (
  person_id  uuid not null references public.people on delete cascade,
  day        date not null,
  created_at timestamptz not null default now(),
  primary key (person_id, day)
);

-- A cheer is one person sending another a 🔥 on a given day.
create table if not exists public.cheers (
  from_id    uuid not null references public.people on delete cascade,
  to_id      uuid not null references public.people on delete cascade,
  day        date not null,
  created_at timestamptz not null default now(),
  primary key (from_id, to_id, day),
  check (from_id <> to_id)
);

-- The organizer can set the group code, reset PINs and remove people.
alter table public.people add column if not exists is_admin boolean not null default false;
-- The first person who joined runs the group (only if nobody does yet).
update public.people set is_admin = true
  where id = (select id from public.people order by created_at limit 1)
    and not exists (select 1 from public.people where is_admin);

-- Group settings, such as the code people need to see or join the group.
create table if not exists public.settings (
  key   text primary key,
  value text not null
);

-- Phones that turned on notifications (a browser push subscription each).
create table if not exists public.push_subs (
  endpoint   text primary key,
  person_id  uuid not null references public.people on delete cascade,
  sub        jsonb not null,
  created_at timestamptz not null default now()
);
-- Cheers get a notification once.
alter table public.cheers add column if not exists notified boolean not null default false;

-- A signed-in phone. Only a hash of its key is stored.
create table if not exists public.sessions (
  key_hash   text primary key,
  person_id  uuid not null references public.people on delete cascade,
  created_at timestamptz not null default now(),
  last_used  timestamptz not null default now()
);
create index if not exists sessions_person on public.sessions (person_id);

-- Each person's checklist ticks and water for a day, so they follow them to any phone.
create table if not exists public.day_logs (
  person_id  uuid not null references public.people on delete cascade,
  day        date not null,
  ticks      jsonb not null default '[]',   -- ids of ticked items, e.g. ["read","pray"]
  water      jsonb not null default '[]',   -- each drink in mL, in order (undo takes the last)
  updated_at timestamptz not null default now(),
  primary key (person_id, day)
);

-- Lock the tables: row level security on, no policies, no grants.
alter table public.people   enable row level security;
alter table public.pins     enable row level security;
alter table public.checkins enable row level security;
alter table public.resets   enable row level security;
alter table public.cheers   enable row level security;
alter table public.sessions enable row level security;
alter table public.settings enable row level security;
alter table public.push_subs enable row level security;
alter table public.day_logs enable row level security;
revoke all on public.people, public.pins, public.checkins, public.resets, public.cheers, public.sessions, public.settings, public.push_subs from anon, authenticated;

-- ---------- helpers (not reachable from the web) ----------

-- The group's local date. Change the time zone here if the group moves.
create or replace function private.local_today() returns date
language sql stable as $$ select (now() at time zone 'America/Edmonton')::date $$;

-- Checks a PIN. Wrong PINs add up; every 8th locks sign-in for 15 min, 30, 60 ... up to 24 h.
create or replace function private.auth(p_id uuid, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r public.pins%rowtype; n int;
begin
  select * into r from public.pins where person_id = p_id for update;
  if not found then return 'no_user'; end if;
  if r.locked_until is not null and r.locked_until > now() then return 'locked'; end if;
  if r.pin_hash = crypt(coalesce(p_pin, ''), r.pin_hash) then
    update public.pins set failed = 0, locked_until = null where person_id = p_id;
    return 'ok';
  end if;
  n := r.failed + 1;
  update public.pins set failed = n,
    locked_until = case when n % 8 = 0
      then now() + least(interval '24 hours', interval '15 minutes' * power(2, n / 8 - 1)) end
  where person_id = p_id;
  return 'bad_pin';
end $$;

-- Makes a new key for a phone and returns it. Keeps each person's 10 newest phones.
create or replace function private.new_session(p_id uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare k text := encode(gen_random_bytes(32), 'hex');
begin
  insert into public.sessions (key_hash, person_id) values (encode(digest(k, 'sha256'), 'hex'), p_id);
  delete from public.sessions where person_id = p_id and key_hash not in (
    select key_hash from public.sessions where person_id = p_id order by last_used desc limit 10);
  return k;
end $$;

create or replace function private.session_ok(p_id uuid, p_key text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  update public.sessions set last_used = now()
    where key_hash = encode(digest(coalesce(p_key, ''), 'sha256'), 'hex') and person_id = p_id;
  if found then return 'ok'; end if;
  return 'signed_out';
end $$;

-- True when no group code is set, or the code matches (case and spaces ignored).
-- A wrong code waits a second, to make guessing slow.
create or replace function private.code_ok(p_code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  select value into c from public.settings where key = 'group_code';
  if c is null or c = '' then return true; end if;
  if lower(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) = lower(regexp_replace(c, '\s', '', 'g')) then return true; end if;
  perform pg_sleep(1);
  return false;
end $$;

create or replace function private.admin_ok(p_id uuid, p_key text) returns text
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return s; end if;
  if not exists (select 1 from public.people where id = p_id and is_admin) then return 'not_admin'; end if;
  return 'ok';
end $$;

-- The notification sender proves itself with a secret; only its SHA-256 hash is stored
-- (settings key 'push_secret_hash'), and the secret itself lives in GitHub's secret storage.
create or replace function private.sender_ok(p_secret text) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (select 1 from public.settings where key = 'push_secret_hash'
                 and value = encode(digest(coalesce(p_secret, ''), 'sha256'), 'hex'))
$$;

revoke all on schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

-- ---------- functions the web page calls ----------

-- Older versions took the PIN on every change; those are replaced by key-based ones.
drop function if exists public.set_checkin(uuid, text, date, boolean);
drop function if exists public.restart_count(uuid, text, date);
drop function if exists public.send_cheer(uuid, text, uuid, date);
drop function if exists public.save_plan(uuid, text, text, text, text, text, text);
drop function if exists public.save_plan(uuid, text, text, text, text, text, text, text);
drop function if exists public.sign_in(uuid, text);
drop function if exists public.join_challenge(text, text, text);
drop function if exists public.join_challenge(text, text, text, text);
drop function if exists public.sign_in(uuid, text, text);
drop function if exists public.get_board(date);
drop function if exists public.get_board(date, text, uuid, text);

-- Signed-in phones see the group with their key; everyone else needs the group code.
create function public.get_board(p_since date, p_code text default null, p_id uuid default null, p_key text default null) returns json
language plpgsql security definer set search_path = public as $$
declare signed_in boolean := p_id is not null and private.session_ok(p_id, p_key) = 'ok';
begin
  if not (signed_in or private.code_ok(p_code)) then
    return json_build_object('status', 'need_code');
  end if;
  return json_build_object(
    'status', 'ok',
    'people', coalesce((
      select json_agg(json_build_object(
        'id', id, 'name', name, 'birthday', birthday, 'diet', diet,
        'mods', mods, 'encourage', encourage, 'reading', reading, 'extras', extras,
        'joined', (created_at at time zone 'America/Edmonton')::date, 'admin', is_admin
      ) order by lower(name)) from public.people), '[]'::json),
    'checkins', coalesce((
      select json_agg(json_build_array(person_id, day)) from public.checkins where day >= p_since), '[]'::json),
    'resets', coalesce((
      select json_agg(json_build_array(person_id, day)) from public.resets where day >= p_since), '[]'::json),
    'cheers', coalesce((
      select json_agg(json_build_array(from_id, to_id, day)) from public.cheers
      where day >= private.local_today() - 2), '[]'::json),
    -- only your own checklist and water, only to your own signed-in phone
    'days', case when signed_in then coalesce((
      select json_agg(json_build_array(day, ticks, water)) from public.day_logs
      where person_id = p_id and day >= private.local_today() - 3), '[]'::json) end
  );
end $$;

create function public.join_challenge(p_name text, p_pin text, p_birthday text, p_code text default null) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare new_id uuid;
begin
  if not private.code_ok(p_code) then return json_build_object('status', 'need_code'); end if;
  if coalesce(p_pin, '') !~ '^\d{4}$' then return json_build_object('status', 'bad_pin_format'); end if;
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 40 then return json_build_object('status', 'bad_name'); end if;
  if exists (select 1 from public.people where lower(trim(name)) = lower(trim(p_name))) then
    return json_build_object('status', 'name_taken');
  end if;
  insert into public.people (name, birthday, is_admin)
    values (trim(p_name), case when p_birthday ~ '^\d{2}-\d{2}$' then p_birthday end,
            not exists (select 1 from public.people))
    returning id into new_id;
  insert into public.pins (person_id, pin_hash) values (new_id, crypt(p_pin, gen_salt('bf')));
  return json_build_object('status', 'ok', 'id', new_id, 'key', private.new_session(new_id));
end $$;

create function public.sign_in(p_id uuid, p_pin text, p_code text default null) returns json
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if not private.code_ok(p_code) then return json_build_object('status', 'need_code'); end if;
  s := private.auth(p_id, p_pin);
  if s <> 'ok' then return json_build_object('status', s); end if;
  return json_build_object('status', 'ok', 'key', private.new_session(p_id));
end $$;

create or replace function public.sign_out(p_id uuid, p_key text) returns json
language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from public.sessions where person_id = p_id and key_hash = encode(digest(coalesce(p_key, ''), 'sha256'), 'hex');
  return json_build_object('status', 'ok');
end $$;

create function public.set_checkin(p_id uuid, p_key text, p_day date, p_done boolean) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_day not between private.local_today() - 2 and private.local_today() + 1 then
    return json_build_object('status', 'bad_day');
  end if;
  if p_done then
    insert into public.checkins (person_id, day) values (p_id, p_day) on conflict do nothing;
  else
    delete from public.checkins where person_id = p_id and day = p_day;
  end if;
  return json_build_object('status', 'ok');
end $$;

create function public.restart_count(p_id uuid, p_key text, p_day date) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_day not between private.local_today() - 2 and private.local_today() + 1 then
    return json_build_object('status', 'bad_day');
  end if;
  delete from public.checkins where person_id = p_id and day = p_day;
  insert into public.resets (person_id, day) values (p_id, p_day) on conflict do nothing;
  return json_build_object('status', 'ok');
end $$;

create function public.send_cheer(p_id uuid, p_key text, p_to uuid, p_day date) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_to = p_id or not exists (select 1 from public.people where id = p_to) then
    return json_build_object('status', 'bad_target');
  end if;
  if p_day not between private.local_today() - 2 and private.local_today() + 1 then
    return json_build_object('status', 'bad_day');
  end if;
  insert into public.cheers (from_id, to_id, day) values (p_id, p_to, p_day) on conflict do nothing;
  return json_build_object('status', 'ok');
end $$;

create function public.save_plan(
  p_id uuid, p_key text, p_birthday text, p_diet text, p_mods text, p_encourage text, p_reading text, p_extras text
) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  update public.people set
    birthday  = case when p_birthday ~ '^\d{2}-\d{2}$' then p_birthday end,
    diet      = left(coalesce(p_diet, ''), 2000),
    mods      = left(coalesce(p_mods, ''), 2000),
    encourage = left(coalesce(p_encourage, ''), 2000),
    reading   = left(coalesce(p_reading, ''), 300),
    extras    = left(coalesce(p_extras, ''), 600)
  where id = p_id;
  return json_build_object('status', 'ok');
end $$;

-- Saves the whole checklist and water log for one day (the phone sends all of it each time).
create or replace function public.save_day(p_id uuid, p_key text, p_day date, p_ticks jsonb, p_water jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_day not between private.local_today() - 2 and private.local_today() + 1 then
    return json_build_object('status', 'bad_day');
  end if;
  if jsonb_typeof(p_ticks) is distinct from 'array' or jsonb_typeof(p_water) is distinct from 'array' then
    return json_build_object('status', 'bad_data');
  end if;
  if jsonb_array_length(p_ticks) > 40 or jsonb_array_length(p_water) > 100
     or exists (select 1 from jsonb_array_elements(p_ticks) e
                where case when jsonb_typeof(e) = 'string' then char_length(e #>> '{}') > 120 else true end)
     or exists (select 1 from jsonb_array_elements(p_water) e
                where case when jsonb_typeof(e) = 'number' then (e #>> '{}')::numeric not between 1 and 5000 else true end) then
    return json_build_object('status', 'bad_data');
  end if;
  insert into public.day_logs (person_id, day, ticks, water) values (p_id, p_day, p_ticks, p_water)
    on conflict (person_id, day) do update set ticks = excluded.ticks, water = excluded.water, updated_at = now();
  delete from public.day_logs where person_id = p_id and day < private.local_today() - 14;
  return json_build_object('status', 'ok');
end $$;

-- ---------- notifications ----------

create or replace function public.save_push(p_id uuid, p_key text, p_sub jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if coalesce(p_sub->>'endpoint', '') !~ '^https://' then return json_build_object('status', 'bad_sub'); end if;
  insert into public.push_subs (endpoint, person_id, sub) values (p_sub->>'endpoint', p_id, p_sub)
    on conflict (endpoint) do update set person_id = excluded.person_id, sub = excluded.sub;
  return json_build_object('status', 'ok');
end $$;

create or replace function public.delete_push(p_id uuid, p_key text, p_endpoint text) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.session_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  delete from public.push_subs where endpoint = p_endpoint and person_id = p_id;
  return json_build_object('status', 'ok');
end $$;

-- For the sender only. 'reminder': people not checked in today, once per day.
-- 'cheers': cheers from today not yet notified, grouped per person, then marked as sent.
create or replace function public.push_jobs(p_secret text, p_kind text) returns json
language plpgsql security definer set search_path = public as $$
declare d date := private.local_today(); out json;
begin
  if not private.sender_ok(p_secret) then return json_build_object('status', 'denied'); end if;
  if p_kind = 'reminder' then
    if exists (select 1 from public.settings where key = 'last_reminder' and value = d::text) then
      return json_build_object('status', 'ok', 'jobs', '[]'::json);
    end if;
    insert into public.settings (key, value) values ('last_reminder', d::text)
      on conflict (key) do update set value = excluded.value;
    select coalesce(json_agg(json_build_object('sub', s.sub, 'name', p.name)), '[]'::json) into out
      from public.push_subs s join public.people p on p.id = s.person_id
      where not exists (select 1 from public.checkins c where c.person_id = p.id and c.day = d)
        and not exists (select 1 from public.resets r where r.person_id = p.id and r.day = d);
    return json_build_object('status', 'ok', 'jobs', out);
  elsif p_kind = 'cheers' then
    with fresh as (
      update public.cheers set notified = true
        where not notified and day >= d - 1
        returning from_id, to_id
    ), per_person as (
      select f.to_id, json_agg(distinct p.name) as names from fresh f join public.people p on p.id = f.from_id group by f.to_id
    )
    select coalesce(json_agg(json_build_object('sub', s.sub, 'names', pp.names)), '[]'::json) into out
      from per_person pp join public.push_subs s on s.person_id = pp.to_id;
    return json_build_object('status', 'ok', 'jobs', out);
  end if;
  return json_build_object('status', 'bad_kind');
end $$;

-- The sender reports subscriptions the browser says are gone.
create or replace function public.push_gone(p_secret text, p_endpoint text) returns json
language plpgsql security definer set search_path = public as $$
begin
  if not private.sender_ok(p_secret) then return json_build_object('status', 'denied'); end if;
  delete from public.push_subs where endpoint = p_endpoint;
  return json_build_object('status', 'ok');
end $$;

-- What starts the sender. GitHub's own schedule skips most runs, so the database's
-- clock (pg_cron) checks every 5 minutes and asks GitHub to run the sender when
-- something is due: the 9pm reminder, or cheers waiting to go out (8am to 11pm).
-- It needs a GitHub token that can only run this repo's workflows, kept in Vault:
--   select vault.create_secret('github_pat_...', 'github_dispatch_token');
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create or replace function private.dispatch_notify(p_kind text default 'auto') returns text
language plpgsql security definer set search_path = public as $$
declare tok text;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token';
  if tok is null then return 'no token in vault'; end if;
  insert into public.settings (key, value) values ('last_dispatch', now()::text)
    on conflict (key) do update set value = excluded.value;
  perform net.http_post(
    url := 'https://api.github.com/repos/Ch3rubim/75hard/actions/workflows/notify.yml/dispatches',
    body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('kind', p_kind)),
    headers := jsonb_build_object('Authorization', 'Bearer ' || tok, 'Accept', 'application/vnd.github+json',
      'Content-Type', 'application/json', 'User-Agent', '75hard-notify', 'X-GitHub-Api-Version', '2022-11-28'),
    timeout_milliseconds := 10000);
  return 'sent';
end $$;

create or replace function private.notify_tick() returns void
language plpgsql security definer set search_path = public as $$
declare
  t timestamp := now() at time zone 'America/Edmonton';
  d date := t::date;
  hr int := extract(hour from t);
  last timestamptz;
begin
  if d > date '2027-03-16' then return; end if;  -- HARD_END in config.js
  -- a run takes a minute or two to start; don't ask twice for the same thing
  select value::timestamptz into last from public.settings where key = 'last_dispatch';
  if last > now() - interval '10 minutes' then return; end if;
  if (hr between 21 and 22 and not exists (select 1 from public.settings where key = 'last_reminder' and value = d::text))
     or (hr between 8 and 22 and exists (select 1 from public.cheers where not notified and day >= d - 1)) then
    perform private.dispatch_notify('auto');
  end if;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
select cron.schedule('75hard-notify', '*/5 * * * *', 'select private.notify_tick()');

-- ---------- organizer tools ----------

create or replace function public.admin_info(p_id uuid, p_key text) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.admin_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  return json_build_object('status', 'ok', 'code', (select value from public.settings where key = 'group_code'));
end $$;

create or replace function public.admin_set_code(p_id uuid, p_key text, p_code text) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.admin_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if char_length(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) not between 6 and 40 then
    return json_build_object('status', 'bad_code');
  end if;
  insert into public.settings (key, value) values ('group_code', trim(p_code))
    on conflict (key) do update set value = excluded.value;
  return json_build_object('status', 'ok');
end $$;

create or replace function public.admin_reset_pin(p_id uuid, p_key text, p_target uuid, p_pin text) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare s text := private.admin_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if coalesce(p_pin, '') !~ '^\d{4}$' then return json_build_object('status', 'bad_pin_format'); end if;
  update public.pins set pin_hash = crypt(p_pin, gen_salt('bf')), failed = 0, locked_until = null where person_id = p_target;
  if not found then return json_build_object('status', 'no_user'); end if;
  -- sign them out everywhere (except the organizer's own phone, if they reset themselves)
  delete from public.sessions where person_id = p_target
    and key_hash <> encode(digest(coalesce(p_key, ''), 'sha256'), 'hex');
  return json_build_object('status', 'ok');
end $$;

create or replace function public.admin_remove(p_id uuid, p_key text, p_target uuid) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.admin_ok(p_id, p_key);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_target = p_id then return json_build_object('status', 'bad_target'); end if;
  delete from public.people where id = p_target;
  return json_build_object('status', 'ok');
end $$;

grant execute on function public.get_board(date, text, uuid, text)                   to anon, authenticated;
grant execute on function public.join_challenge(text, text, text, text)              to anon, authenticated;
grant execute on function public.sign_in(uuid, text, text)                           to anon, authenticated;
grant execute on function public.save_push(uuid, text, jsonb)                        to anon, authenticated;
grant execute on function public.save_day(uuid, text, date, jsonb, jsonb)            to anon, authenticated;
grant execute on function public.delete_push(uuid, text, text)                       to anon, authenticated;
grant execute on function public.push_jobs(text, text)                               to anon, authenticated;
grant execute on function public.push_gone(text, text)                               to anon, authenticated;
grant execute on function public.admin_info(uuid, text)                              to anon, authenticated;
grant execute on function public.admin_set_code(uuid, text, text)                    to anon, authenticated;
grant execute on function public.admin_reset_pin(uuid, text, uuid, text)             to anon, authenticated;
grant execute on function public.admin_remove(uuid, text, uuid)                      to anon, authenticated;
grant execute on function public.sign_out(uuid, text)                                to anon, authenticated;
grant execute on function public.set_checkin(uuid, text, date, boolean)              to anon, authenticated;
grant execute on function public.restart_count(uuid, text, date)                     to anon, authenticated;
grant execute on function public.send_cheer(uuid, text, uuid, date)                  to anon, authenticated;
grant execute on function public.save_plan(uuid, text, text, text, text, text, text, text) to anon, authenticated;
