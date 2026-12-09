-- 75 Hard tracker: database setup for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run again: it replaces the functions and keeps existing data.
--
-- How access works: the web page can only call the functions at the bottom.
-- Nobody can read or change the tables directly, and every change needs the
-- person's 4-digit PIN. After 8 wrong PINs, that person is locked for 15 minutes.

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

-- Lock the tables: row level security on, no policies, no grants.
alter table public.people   enable row level security;
alter table public.pins     enable row level security;
alter table public.checkins enable row level security;
alter table public.resets   enable row level security;
alter table public.cheers   enable row level security;
revoke all on public.people, public.pins, public.checkins, public.resets, public.cheers from anon, authenticated;

-- ---------- helpers (not reachable from the web) ----------

-- The group's local date. Change the time zone here if the group moves.
create or replace function private.local_today() returns date
language sql stable as $$ select (now() at time zone 'America/Edmonton')::date $$;

create or replace function private.auth(p_id uuid, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r public.pins%rowtype;
begin
  select * into r from public.pins where person_id = p_id for update;
  if not found then return 'no_user'; end if;
  if r.locked_until is not null and r.locked_until > now() then return 'locked'; end if;
  if r.pin_hash = crypt(coalesce(p_pin, ''), r.pin_hash) then
    update public.pins set failed = 0, locked_until = null where person_id = p_id;
    return 'ok';
  end if;
  if r.failed + 1 >= 8 then
    update public.pins set failed = 0, locked_until = now() + interval '15 minutes' where person_id = p_id;
  else
    update public.pins set failed = r.failed + 1 where person_id = p_id;
  end if;
  return 'bad_pin';
end $$;

revoke all on schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

-- ---------- functions the web page calls ----------

create or replace function public.get_board(p_since date) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'people', coalesce((
      select json_agg(json_build_object(
        'id', id, 'name', name, 'birthday', birthday, 'diet', diet,
        'mods', mods, 'encourage', encourage, 'reading', reading, 'extras', extras
      ) order by lower(name)) from public.people), '[]'::json),
    'checkins', coalesce((
      select json_agg(json_build_array(person_id, day)) from public.checkins where day >= p_since), '[]'::json),
    'resets', coalesce((
      select json_agg(json_build_array(person_id, day)) from public.resets where day >= p_since), '[]'::json),
    'cheers', coalesce((
      select json_agg(json_build_array(from_id, to_id, day)) from public.cheers
      where day >= private.local_today() - 2), '[]'::json)
  )
$$;

create or replace function public.join_challenge(p_name text, p_pin text, p_birthday text) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare new_id uuid;
begin
  if coalesce(p_pin, '') !~ '^\d{4}$' then return json_build_object('status', 'bad_pin_format'); end if;
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 40 then return json_build_object('status', 'bad_name'); end if;
  if exists (select 1 from public.people where lower(trim(name)) = lower(trim(p_name))) then
    return json_build_object('status', 'name_taken');
  end if;
  insert into public.people (name, birthday)
    values (trim(p_name), case when p_birthday ~ '^\d{2}-\d{2}$' then p_birthday end)
    returning id into new_id;
  insert into public.pins (person_id, pin_hash) values (new_id, crypt(p_pin, gen_salt('bf')));
  return json_build_object('status', 'ok', 'id', new_id);
end $$;

create or replace function public.sign_in(p_id uuid, p_pin text) returns json
language plpgsql security definer set search_path = public as $$
begin
  return json_build_object('status', private.auth(p_id, p_pin));
end $$;

create or replace function public.set_checkin(p_id uuid, p_pin text, p_day date, p_done boolean) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.auth(p_id, p_pin);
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

create or replace function public.restart_count(p_id uuid, p_pin text, p_day date) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.auth(p_id, p_pin);
begin
  if s <> 'ok' then return json_build_object('status', s); end if;
  if p_day not between private.local_today() - 2 and private.local_today() + 1 then
    return json_build_object('status', 'bad_day');
  end if;
  delete from public.checkins where person_id = p_id and day = p_day;
  insert into public.resets (person_id, day) values (p_id, p_day) on conflict do nothing;
  return json_build_object('status', 'ok');
end $$;

create or replace function public.send_cheer(p_id uuid, p_pin text, p_to uuid, p_day date) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.auth(p_id, p_pin);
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

drop function if exists public.save_plan(uuid, text, text, text, text, text, text);
create or replace function public.save_plan(
  p_id uuid, p_pin text, p_birthday text, p_diet text, p_mods text, p_encourage text, p_reading text, p_extras text
) returns json
language plpgsql security definer set search_path = public as $$
declare s text := private.auth(p_id, p_pin);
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

grant execute on function public.get_board(date)                                   to anon, authenticated;
grant execute on function public.join_challenge(text, text, text)                  to anon, authenticated;
grant execute on function public.sign_in(uuid, text)                               to anon, authenticated;
grant execute on function public.set_checkin(uuid, text, date, boolean)            to anon, authenticated;
grant execute on function public.restart_count(uuid, text, date)                   to anon, authenticated;
grant execute on function public.send_cheer(uuid, text, uuid, date)              to anon, authenticated;
grant execute on function public.save_plan(uuid, text, text, text, text, text, text, text) to anon, authenticated;
