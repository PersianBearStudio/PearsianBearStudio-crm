-- PersianBearStudio CRM - 0012 verification (optional, safe to re-run)
--
-- Pure assertions: every block RAISES an exception when a condition is not
-- met, so running this after `supabase db push` (or pasting it into the SQL
-- editor) tells you immediately whether the schema landed as designed.
-- Nothing here writes data.

do $$
begin
  -- 1. RLS is on for every CRM table.
  if exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname in (
        'admin_profiles', 'customers', 'inquiries', 'inquiry_notes',
        'email_templates', 'communications', 'activity_logs',
        'crm_settings', 'crm_sync_failures'
      )
      and not c.relrowsecurity
  ) then
    raise exception 'verify failed: at least one CRM table has RLS disabled';
  end if;

  -- 2. The admin helper is SECURITY DEFINER with a pinned search_path.
  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'is_crm_admin'
      and p.prosecdef
      and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path%'
  ) then
    raise exception 'verify failed: public.is_crm_admin is missing or not pinned';
  end if;

  -- 3. No policy anywhere admits the anon role.
  if exists (
    select 1
    from pg_policies pol
    where pol.schemaname = 'public' and pol.roles = array['anon']::name[]
  ) then
    raise exception 'verify failed: an anon policy exists on a CRM table';
  end if;

  -- 4. Activity history is append-only.
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'activity_logs'
      and cmd in ('UPDATE', 'DELETE')
  ) then
    raise exception 'verify failed: activity_logs is not append-only';
  end if;

  -- 5. System templates cannot be deleted.
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'email_templates'
      and cmd = 'DELETE' and qual like '%is_system%'
  ) then
    raise exception 'verify failed: email_templates delete policy does not protect system rows';
  end if;

  -- 6. Exactly the seven named system templates exist.
  if (select count(*) from public.email_templates where is_system) <> 7 then
    raise exception 'verify failed: expected 7 system templates, found %',
      (select count(*) from public.email_templates where is_system);
  end if;

  if exists (
    select 1 from public.email_templates
    where name not in (
      'Inquiry Received Confirmation',
      'Request for More Information',
      'Project Proposal',
      'Project Follow-Up',
      'Project Accepted',
      'Project Rejected',
      'General Customer Response'
    )
  ) then
    raise exception 'verify failed: an unexpected template row exists (demo data must never be seeded)';
  end if;

  -- 7. Settings is a single row and carries no stored integration claim.
  if (select count(*) from public.crm_settings) <> 1 then
    raise exception 'verify failed: crm_settings must hold exactly one row';
  end if;
  if (select integrations from public.crm_settings limit 1) <> '{}'::jsonb then
    raise exception 'verify failed: crm_settings.integrations must stay empty (status is computed at read time)';
  end if;

  -- 8. The website trigger exists only if public.orders exists - and then
  --    it must be there (both states are valid, so this is informational).
  raise notice 'website sync trigger present: %',
    exists (
      select 1 from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
      where t.tgname = 'crm_orders_ingest' and n.nspname = 'public' and c.relname = 'orders'
    );

  raise notice 'persianbear-crm schema verification passed';
end $$;
