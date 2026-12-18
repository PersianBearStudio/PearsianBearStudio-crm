-- PersianBearStudio CRM - 0002 admin profiles
--
-- One row per Supabase Auth user. The row is created by a trigger on
-- auth.users, so provisioning is just: Dashboard -> Authentication -> Users
-- -> Add user (email + password, email confirm ON). No registration path
-- exists in the CRM.
--
-- The FIRST user created becomes `owner`, every later user `viewer`; only
-- owner/admin pass is_crm_admin() (see 0010). The allowlisted login email
-- is enforced separately by the Worker (ADMIN_EMAIL), fail closed.

create table if not exists public.admin_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  -- Plain text + lower() unique index, no citext dependency (review note 2).
  email text not null,
  display_name text not null default 'Administrator',
  role text not null default 'viewer' check (role in ('owner', 'admin', 'viewer')),
  avatar_initials text not null default 'A',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

create unique index if not exists admin_profiles_email_key
  on public.admin_profiles (lower(email));

create index if not exists admin_profiles_role_idx
  on public.admin_profiles (role);

create or replace trigger admin_profiles_set_updated_at
  before update on public.admin_profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level profile creation from an auth.users insert.
-- SECURITY DEFINER + pinned search_path so it does not recurse through RLS
-- on admin_profiles (review note 2).
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing bigint;
  v_role text;
  v_local text;
  v_initials text;
begin
  if new.email is null then
    return new;
  end if;

  select count(*) into v_existing from public.admin_profiles;

  -- First provisioned account owns the CRM; everyone else starts as viewer
  -- (the Worker still refuses anything that is not the ADMIN_EMAIL allowlist).
  if v_existing = 0 then
    v_role := 'owner';
  else
    v_role := 'viewer';
  end if;

  v_local := split_part(lower(new.email), '@', 1);
  v_initials := upper(left(coalesce(nullif(v_local, ''), 'a'), 2));

  insert into public.admin_profiles (id, email, display_name, role, avatar_initials)
  values (
    new.id,
    new.email,
    coalesce(nullif(split_part(new.email, '@', 1), ''), 'Administrator'),
    v_role,
    v_initials
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- Trigger functions are invoked by whoever inserts into auth.users (in
-- Supabase that is supabase_auth_admin, which is not in our default-privilege
-- list). Keep PUBLIC execute: a trigger function cannot be called directly,
-- so this grants nothing usable to a client while keeping the trigger legal.
grant execute on function public.handle_new_auth_user() to public;
