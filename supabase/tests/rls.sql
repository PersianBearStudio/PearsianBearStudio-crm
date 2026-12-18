-- PersianBearStudio CRM - RLS probe (INTEGRATION_ARCHITECTURE.md §9.3)
-- ---------------------------------------------------------------------------
-- Run ONLY against a real Supabase project, with a real session:
--
--   psql "$SUPABASE_DB_URL" -f supabase/tests/rls.sql \
--        -v admin_sub='<uuid of the owner/admin auth user>' \
--        -v viewer_sub='<uuid of the viewer auth user>'
--
-- Every check prints PASS/FAIL; any FAIL means RLS is not doing what the
-- migrations promise. The whole probe runs inside ONE transaction:
-- SET LOCAL only takes effect inside a transaction, and the final ROLLBACK
-- means nothing here ever writes to a table.
--
-- Credential-gated: the agents cannot run this (no project, no DB URL).
-- ---------------------------------------------------------------------------
\set ON_ERROR_STOP on

begin;

\echo '--- 1. anon reads nothing (no anon policies, everything revoked) ---'
set local role anon;
set local request.jwt.claims = '';
do $$
declare
  v_n integer;
begin
  select count(*) into v_n from public.inquiries;
  if v_n = 0 then
    raise notice 'PASS: anon sees 0 inquiries';
  else
    raise warning 'FAIL: anon read % inquiries', v_n;
  end if;
exception
  when insufficient_privilege then
    raise notice 'PASS: anon select refused outright';
end $$;
do $$
declare
  v_n integer;
begin
  select count(*) into v_n from public.activity_logs;
  if v_n = 0 then
    raise notice 'PASS: anon sees 0 activity rows';
  else
    raise warning 'FAIL: anon read % activity rows', v_n;
  end if;
exception
  when insufficient_privilege then
    raise notice 'PASS: anon select refused outright';
end $$;

reset role;

\echo '--- 2. non-admin (viewer) reads nothing ---'
set local role authenticated;
set local request.jwt.claims = '{"sub": "' || :'viewer_sub' || '", "role": "authenticated"}';
select case when count(*) = 0 then 'PASS' else 'FAIL' end as viewer_inquiries
  from public.inquiries;
select case when public.is_crm_admin() = false then 'PASS' else 'FAIL' end as viewer_is_not_admin;

\echo '--- 3. admin reads ---'
set local request.jwt.claims = '{"sub": "' || :'admin_sub' || '", "role": "authenticated"}';
select case when public.is_crm_admin() = true then 'PASS' else 'FAIL' end as admin_is_admin;
select case when count(*) > 0 then 'PASS' else 'FAIL' end as admin_sees_inquiries
  from public.inquiries;
select case when count(*) > 0 then 'PASS' else 'FAIL' end as admin_sees_settings
  from public.crm_settings;

\echo '--- 4. admin can update own profile only ---'
do $$
declare
  v_sub uuid := current_setting('request.jwt.claims')::jsonb ->> 'sub';
  v_n integer;
begin
  update public.admin_profiles set display_name = display_name where id = v_sub;
  get diagnostics v_n = row_count;
  if v_n = 1 then
    raise notice 'PASS: admin updated own profile';
  else
    raise warning 'FAIL: admin profile update affected % rows', v_n;
  end if;
end $$;

\echo '--- 4b. viewer cannot promote its own profile to owner ---'
set local request.jwt.claims = '{"sub": "' || :'viewer_sub' || '", "role": "authenticated"}';
do $$
declare
  v_sub uuid := current_setting('request.jwt.claims')::jsonb ->> 'sub';
begin
  update public.admin_profiles set role = 'owner' where id = v_sub;
  raise warning 'FAIL: a viewer updated its own role';
exception
  when insufficient_privilege then
    raise notice 'PASS: viewer self-promotion refused by the column grant';
end $$;

\echo '--- 4c. viewer cannot mint reference numbers ---'
do $$
begin
  perform public.next_ref('INQ', 'inquiry_ref_seq', true, 4);
  raise warning 'FAIL: viewer minted a reference number';
exception
  when insufficient_privilege then
    raise notice 'PASS: next_ref refuses a viewer';
end $$;

\echo '--- 5. activity is append-only (no update/delete privilege) ---'
set local request.jwt.claims = '{"sub": "' || :'admin_sub' || '", "role": "authenticated"}';
insert into public.activity_logs (type, actor_id, summary)
values ('inquiry_updated', :'admin_sub', 'rls probe (rolled back)');
do $$
declare
  v_n integer;
begin
  update public.activity_logs set summary = 'tampered' where summary = 'rls probe (rolled back)';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise notice 'PASS: activity update affected 0 rows';
  else
    raise warning 'FAIL: activity update affected % rows', v_n;
  end if;
exception
  when insufficient_privilege then
    raise notice 'PASS: activity update refused';
end $$;
do $$
declare
  v_n integer;
begin
  delete from public.activity_logs where summary = 'rls probe (rolled back)';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise notice 'PASS: activity delete affected 0 rows';
  else
    raise warning 'FAIL: activity delete affected % rows', v_n;
  end if;
exception
  when insufficient_privilege then
    raise notice 'PASS: activity delete refused';
end $$;

\echo '--- 6. system templates cannot be deleted ---'
do $$
declare
  v_n integer;
begin
  delete from public.email_templates where is_system;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise notice 'PASS: system templates survived';
  else
    raise warning 'FAIL: % system templates deleted', v_n;
  end if;
exception
  when insufficient_privilege then
    raise notice 'PASS: delete refused';
end $$;

\echo '--- 7. website sync functions are not executable by anon/authenticated ---'
select case when has_function_privilege('anon', 'public.crm_ingest_order()', 'EXECUTE')
                 = false
            and has_function_privilege('authenticated', 'public.crm_ingest_order()', 'EXECUTE')
                 = false
            then 'PASS' else 'FAIL' end as ingest_not_granted_to_clients
  from (select 1) as t;

\echo '--- 8. crm_integration_status view is readable by the admin ---'
select case when count(*) = 1 then 'PASS' else 'FAIL' end as integration_status_readable
  from public.crm_integration_status;

\echo '--- 8b. crm_integration_status view is empty for the viewer ---'
set local request.jwt.claims = '{"sub": "' || :'viewer_sub' || '", "role": "authenticated"}';
select case when count(*) = 0 then 'PASS' else 'FAIL' end as integration_status_hidden_from_viewer
  from public.crm_integration_status;

rollback;
