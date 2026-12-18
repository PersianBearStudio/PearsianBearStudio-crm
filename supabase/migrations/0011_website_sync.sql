-- PersianBearStudio CRM - 0011 website inquiry sync
--
-- Chosen path (INTEGRATION_ARCHITECTURE.md §3): a database trigger on the
-- website's existing `public.orders` table. The website Worker is NOT
-- changed and NOT redeployed: it keeps POSTing to /api/inquiry exactly as
-- it does today, and the CRM derives a richer record from the same row.
--
-- Safety properties:
--   * every ingest runs inside an exception handler that writes to
--     crm_sync_failures, so a CRM-side problem can NEVER fail or roll back
--     a visitor's submission;
--   * `website_order_id` is unique, so a retry cannot create a duplicate;
--   * the trigger is only created when public.orders actually exists
--     (to_regclass guard), and the row payload is read through to_jsonb()
--     so an unexpected column name degrades to a logged failure instead of
--     an error;
--   * Telegram and the website's own response are untouched.

-- ---------------------------------------------------------------------------
-- Failure log (admin-readable, drives the "N failed syncs" note in Settings)
-- ---------------------------------------------------------------------------
create table if not exists public.crm_sync_failures (
  id bigint generated always as identity primary key,
  order_id text,
  payload jsonb,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists crm_sync_failures_created_at_idx
  on public.crm_sync_failures (created_at desc);

alter table public.crm_sync_failures enable row level security;

drop policy if exists crm_sync_failures_select on public.crm_sync_failures;
create policy crm_sync_failures_select on public.crm_sync_failures
  for select to authenticated
  using (public.is_crm_admin());

revoke all on all tables in schema public from anon;
revoke all on public.crm_sync_failures from authenticated;
grant select on public.crm_sync_failures to authenticated;

-- ---------------------------------------------------------------------------
-- Core ingest: one website order -> customer + inquiry + activity row.
-- SECURITY DEFINER with a pinned search_path; reads only columns the
-- website Worker is known to insert, through jsonb lookups.
--
-- Returns the inquiry id, or NULL when the row was skipped/already present.
-- ---------------------------------------------------------------------------
create or replace function public.crm_ingest_order_row(
  p_order jsonb,
  p_skip_without_id boolean default false
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_id text;
  v_name text;
  v_email text;
  v_company text;
  v_customer_id text;
  v_inquiry_id text;
begin
  if p_order is null then
    return null;
  end if;

  v_order_id := nullif(btrim(coalesce(p_order ->> 'id', '')), '');
  v_name := nullif(btrim(coalesce(p_order ->> 'full_name', '')), '');
  v_email := nullif(lower(btrim(coalesce(p_order ->> 'email', ''))), '');
  v_company := nullif(btrim(coalesce(p_order ->> 'company', '')), '');

  if v_email is null then
    if v_name is null and coalesce(p_order ->> 'email', '') = '' then
      raise exception 'website order payload has neither email nor full_name - public.orders column mapping mismatch';
    end if;
    -- A row without an email cannot become an inquiry (email is NOT NULL);
    -- skip it quietly rather than logging noise for every such row.
    return null;
  end if;

  if p_skip_without_id and v_order_id is null then
    return null;
  end if;

  -- Customer: match on lower(email), reuse or create (brief section 3.3).
  select id into v_customer_id
  from public.customers
  where lower(email) = v_email
  limit 1;

  if v_customer_id is null then
    insert into public.customers (full_name, email, company_name, notes)
    values (coalesce(v_name, v_email), btrim(p_order ->> 'email'), v_company, '')
    returning id into v_customer_id;
  else
    update public.customers
       set company_name = case
                            when company_name is null or btrim(company_name) = ''
                              then coalesce(v_company, company_name)
                            else company_name
                          end,
           updated_at = now()
     where id = v_customer_id;
  end if;

  -- Idempotency: the unique website_order_id index is the hard guard, this
  -- check just avoids relying on an exception for the common retry case.
  if v_order_id is not null then
    select id into v_inquiry_id
    from public.inquiries
    where website_order_id = v_order_id
    limit 1;
    if v_inquiry_id is not null then
      return v_inquiry_id;
    end if;
  end if;

  insert into public.inquiries (
    customer_id,
    full_name,
    email,
    company_name,
    project_type,
    project_description,
    target_audience,
    current_website_url,
    customer_problem,
    expected_timeline,
    budget,
    additional_details,
    status,
    source,
    website_order_id,
    submitted_at,
    updated_at
  )
  values (
    v_customer_id,
    coalesce(v_name, v_email),
    btrim(p_order ->> 'email'),
    v_company,
    coalesce(nullif(btrim(p_order ->> 'project_type'), ''), 'Other'),
    coalesce(nullif(btrim(p_order ->> 'short_description'), ''), 'No description provided.'),
    coalesce(nullif(btrim(p_order ->> 'audience'), ''), ''),
    nullif(btrim(p_order ->> 'current_url'), ''),
    coalesce(nullif(btrim(p_order ->> 'problem'), ''), ''),
    coalesce(nullif(btrim(p_order ->> 'launch_timeframe'), ''), ''),
    coalesce(nullif(btrim(p_order ->> 'budget'), ''), ''),
    nullif(btrim(p_order ->> 'additional_details'), ''),
    'pending_review',
    'website',
    v_order_id,
    now(),
    now()
  )
  returning id into v_inquiry_id;

  -- One activity row, actor NULL (there is no admin behind a visitor).
  insert into public.activity_logs (type, actor_id, inquiry_id, customer_id, summary)
  values (
    'inquiry_created',
    null,
    v_inquiry_id,
    v_customer_id,
    'Website inquiry ' || v_inquiry_id || ' received from ' || coalesce(v_name, v_email) || '.'
  );

  return v_inquiry_id;
end;
$$;

revoke all on function public.crm_ingest_order_row(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.crm_ingest_order_row(jsonb, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- AFTER INSERT trigger on the website's orders table.
-- Failure isolation: any error is logged and swallowed; the visitor's
-- submission and the orders row are never rolled back.
-- ---------------------------------------------------------------------------
create or replace function public.crm_ingest_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payload jsonb;
  v_error text;
begin
  if to_regclass('public.orders') is null then
    return new;
  end if;

  v_payload := to_jsonb(new);

  begin
    perform public.crm_ingest_order_row(v_payload, false);
  exception
    when others then
      v_error := sqlerrm;
      begin
        insert into public.crm_sync_failures (order_id, payload, error)
        values (nullif(btrim(coalesce(v_payload ->> 'id', '')), ''), v_payload, v_error);
      exception
        when others then
          null; -- never let the failure log break the visitor either
      end;
  end;

  return new;
end;
$$;

revoke all on function public.crm_ingest_order() from public, anon, authenticated;
grant execute on function public.crm_ingest_order() to service_role;

do $$
begin
  if to_regclass('public.orders') is not null
     and not exists (
       select 1
       from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace
       where t.tgname = 'crm_orders_ingest'
         and n.nspname = 'public'
         and c.relname = 'orders'
         and not t.tgisinternal
     ) then
    execute 'create trigger crm_orders_ingest after insert on public.orders for each row execute function public.crm_ingest_order()';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Backfill (run ONLY with the user's approval: test rows may exist).
--   select public.crm_backfill_pending_count();   -- dry run, no writes
--   select public.crm_backfill_orders(500);       -- returns rows ingested
-- ---------------------------------------------------------------------------
create or replace function public.crm_backfill_pending_count()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row record;
  v_count bigint := 0;
begin
  if to_regclass('public.orders') is null then
    return 0;
  end if;

  for v_row in execute 'select to_jsonb(o) as payload from public.orders o' loop
    if coalesce(v_row.payload ->> 'id', '') = '' then
      continue;
    end if;
    if exists (
      select 1 from public.inquiries
      where website_order_id = (v_row.payload ->> 'id')
    ) then
      continue;
    end if;
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

create or replace function public.crm_backfill_orders(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_by text := '';
  v_row record;
  v_ingested integer := 0;
  v_failed integer := 0;
  v_limit integer := greatest(coalesce(p_limit, 500), 1);
  v_id text;
begin
  if to_regclass('public.orders') is null then
    return 0;
  end if;

  -- Order by created_at only when that column really exists.
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'orders' and column_name = 'created_at'
  ) then
    v_order_by := ' order by o.created_at asc';
  end if;

  for v_row in execute format('select to_jsonb(o) as payload from public.orders o%s', v_order_by) loop
    exit when (v_ingested + v_failed) >= v_limit;

    v_id := nullif(btrim(coalesce(v_row.payload ->> 'id', '')), '');
    if v_id is null then
      begin
        insert into public.crm_sync_failures (order_id, payload, error)
        values (null, v_row.payload,
                'Backfill skipped: public.orders has no usable id column, so the row cannot be de-duplicated.');
      exception when others then
        null;
      end;
      v_failed := v_failed + 1;
      continue;
    end if;

    if exists (select 1 from public.inquiries where website_order_id = v_id) then
      continue; -- already ingested, does not count against the limit
    end if;

    begin
      if public.crm_ingest_order_row(v_row.payload, true) is not null then
        v_ingested := v_ingested + 1;
      else
        v_failed := v_failed + 1;
      end if;
    exception
      when others then
        begin
          insert into public.crm_sync_failures (order_id, payload, error)
          values (v_id, v_row.payload, sqlerrm);
        exception when others then
          null;
        end;
        v_failed := v_failed + 1;
    end;
  end loop;

  return v_ingested;
end;
$$;

revoke all on function public.crm_backfill_pending_count() from public, anon, authenticated;
revoke all on function public.crm_backfill_orders(integer) from public, anon, authenticated;
grant execute on function public.crm_backfill_pending_count() to service_role;
grant execute on function public.crm_backfill_orders(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Integration status view - the Settings page reads this instead of
-- trusting a stored claim (review note 3). SECURITY INVOKER keeps the
-- caller's rights: the count of crm_sync_failures is then filtered by that
-- table's RLS, so only a CRM admin sees a row (a viewer gets 0 rows, anon
-- has no SELECT grant at all).
-- ---------------------------------------------------------------------------
create or replace view public.crm_integration_status
with (security_invoker = on) as
select
  true as supabase_connected,
  exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where t.tgname = 'crm_orders_ingest'
      and n.nspname = 'public'
      and c.relname = 'orders'
      and not t.tgisinternal
  ) as website_sync_installed,
  (select count(*) from public.crm_sync_failures) as sync_failure_count
-- Review note (James): gate the whole row behind the admin check, so a
-- viewer reading the view gets 0 rows instead of the trigger flag.
where public.is_crm_admin();

revoke all on public.crm_integration_status from public, anon, authenticated;
grant select on public.crm_integration_status to authenticated;
