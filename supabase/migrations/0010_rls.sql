-- PersianBearStudio CRM - 0010 row level security
--
-- Rules (review note 2):
--   * is_crm_admin() is SECURITY DEFINER with a pinned search_path so it
--     reads admin_profiles without recursing into that table's own policy.
--   * an admin can SELECT and UPDATE their OWN profile row - required for
--     last_login_at / session bookkeeping.
--   * anon gets nothing: every table, sequence and helper is revoked.
--   * authenticated gets exactly the CRUD the CRM API needs, nothing more.
--   * activity_logs is append-only (select + insert, no update/delete).
--
-- Table owners (postgres) and service_role bypass RLS, which is what lets
-- the auth trigger (0002) and the website ingest trigger (0011) write rows.

-- ---------------------------------------------------------------------------
-- Helper
-- ---------------------------------------------------------------------------
create or replace function public.is_crm_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.admin_profiles p
    where p.id = (select auth.uid())
      and p.role in ('owner', 'admin')
  );
$$;

revoke all on function public.is_crm_admin() from public, anon;
grant execute on function public.is_crm_admin() to authenticated;

-- Convenience used by several policies: "the caller's own profile row".
create or replace function public.is_own_profile(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_id = (select auth.uid());
$$;

revoke all on function public.is_own_profile(uuid) from public, anon;
grant execute on function public.is_own_profile(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere first (default deny), then add policies.
-- ---------------------------------------------------------------------------
alter table public.admin_profiles enable row level security;
alter table public.customers enable row level security;
alter table public.inquiries enable row level security;
alter table public.inquiry_notes enable row level security;
alter table public.email_templates enable row level security;
alter table public.communications enable row level security;
alter table public.activity_logs enable row level security;
alter table public.crm_settings enable row level security;

-- admin_profiles: admin may read the profile list, but only ever write own.
drop policy if exists admin_profiles_select on public.admin_profiles;
create policy admin_profiles_select on public.admin_profiles
  for select to authenticated
  using (public.is_crm_admin() or public.is_own_profile(id));

drop policy if exists admin_profiles_update_own on public.admin_profiles;
create policy admin_profiles_update_own on public.admin_profiles
  for update to authenticated
  using (public.is_own_profile(id))
  with check (public.is_own_profile(id));

-- No insert/delete policy: profiles are created by the auth.users trigger
-- (security definer, table owner) and removed with the auth user.

-- customers
drop policy if exists customers_all on public.customers;
create policy customers_all on public.customers
  for all to authenticated
  using (public.is_crm_admin())
  with check (public.is_crm_admin());

-- inquiries
drop policy if exists inquiries_all on public.inquiries;
create policy inquiries_all on public.inquiries
  for all to authenticated
  using (public.is_crm_admin())
  with check (public.is_crm_admin());

-- inquiry notes: read and append only (an audit trail, not an editable log)
drop policy if exists inquiry_notes_select on public.inquiry_notes;
create policy inquiry_notes_select on public.inquiry_notes
  for select to authenticated
  using (public.is_crm_admin());

drop policy if exists inquiry_notes_insert on public.inquiry_notes;
create policy inquiry_notes_insert on public.inquiry_notes
  for insert to authenticated
  with check (public.is_crm_admin());

-- email templates: full CRUD, but system rows are never deletable
drop policy if exists email_templates_select on public.email_templates;
create policy email_templates_select on public.email_templates
  for select to authenticated
  using (public.is_crm_admin());

drop policy if exists email_templates_insert on public.email_templates;
create policy email_templates_insert on public.email_templates
  for insert to authenticated
  with check (public.is_crm_admin());

drop policy if exists email_templates_update on public.email_templates;
create policy email_templates_update on public.email_templates
  for update to authenticated
  using (public.is_crm_admin())
  with check (public.is_crm_admin());

drop policy if exists email_templates_delete on public.email_templates;
create policy email_templates_delete on public.email_templates
  for delete to authenticated
  using (public.is_crm_admin() and is_system = false);

-- communications
drop policy if exists communications_all on public.communications;
create policy communications_all on public.communications
  for all to authenticated
  using (public.is_crm_admin())
  with check (public.is_crm_admin());

-- activity: append-only history
drop policy if exists activity_logs_select on public.activity_logs;
create policy activity_logs_select on public.activity_logs
  for select to authenticated
  using (public.is_crm_admin());

drop policy if exists activity_logs_insert on public.activity_logs;
create policy activity_logs_insert on public.activity_logs
  for insert to authenticated
  with check (public.is_crm_admin());

-- settings: admins read and write the single row
drop policy if exists crm_settings_all on public.crm_settings;
create policy crm_settings_all on public.crm_settings
  for all to authenticated
  using (public.is_crm_admin())
  with check (public.is_crm_admin());

-- ---------------------------------------------------------------------------
-- Grants: strip the Supabase defaults (anon/authenticated get ALL on public
-- tables by default), then grant only what the CRM API uses.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;

revoke all on all tables in schema public from authenticated;
revoke all on all sequences in schema public from authenticated;

grant select, insert, update, delete
  on public.admin_profiles, public.customers, public.inquiries,
     public.email_templates, public.communications, public.crm_settings
  to authenticated;

grant select, insert on public.inquiry_notes, public.activity_logs to authenticated;

-- Review note (James, must-fix 1): the blanket UPDATE above would let any
-- signed-in viewer UPDATE its OWN admin_profiles row's role column into
-- 'owner' (the policy only checks the row, not the columns). Strip the
-- table-wide UPDATE and re-grant only the columns the app writes for its
-- own row: profile display fields and session bookkeeping.
revoke update on public.admin_profiles from authenticated;
grant update (display_name, avatar_initials, last_login_at)
  on public.admin_profiles to authenticated;

-- Sequence numbers are minted only through next_ref() (security definer,
-- gated to CRM admins in 0001). No direct nextval for authenticated
-- clients: revoke the blanket sequence grant instead of re-issuing it.

-- The helpers the API and the policies call.
grant execute on function public.next_ref(text, text, boolean, integer) to authenticated;
grant execute on function public.set_updated_at() to authenticated;
grant execute on function public.is_crm_admin() to authenticated;
grant execute on function public.is_own_profile(uuid) to authenticated;

-- Never expose the CRM to unauthenticated clients: anon keeps no table
-- privileges (revoked above) and no policy targets it, so an anonymous
-- query is denied twice over - by ACL and by RLS default-deny.
