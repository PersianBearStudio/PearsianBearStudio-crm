-- PersianBearStudio CRM - 0004 inquiries
--
-- Text primary keys equal the display reference the UI already renders
-- (INQ-2026-0001), so no view, route or formatter changes are needed.
-- `source` + `website_order_id` are how a website submission is recognised
-- and de-duplicated (unique index = idempotent re-ingest).

do $$
begin
  if not exists (select 1 from pg_type where typname = 'inquiry_status' and typnamespace = 'public'::regnamespace) then
    create type public.inquiry_status as enum (
      'pending_review',
      'in_progress',
      'awaiting_customer',
      'resolved',
      'closed'
    );
  end if;
end $$;

create table if not exists public.inquiries (
  id text primary key default public.next_ref('INQ', 'inquiry_ref_seq', true, 4),
  customer_id text references public.customers (id) on delete set null,
  full_name text not null,
  email text not null,
  company_name text,
  project_type text not null,
  project_description text not null default '',
  target_audience text not null default '',
  current_website_url text,
  customer_problem text not null default '',
  expected_timeline text not null default '',
  budget text not null default '',
  additional_details text,
  status public.inquiry_status not null default 'pending_review',
  source text not null default 'crm' check (source in ('website', 'crm')),
  website_order_id text unique,
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists inquiries_status_idx
  on public.inquiries (status);

create index if not exists inquiries_submitted_at_idx
  on public.inquiries (submitted_at desc);

create index if not exists inquiries_updated_at_idx
  on public.inquiries (updated_at desc);

create index if not exists inquiries_customer_id_idx
  on public.inquiries (customer_id);

create index if not exists inquiries_project_type_idx
  on public.inquiries (project_type);

create or replace trigger inquiries_set_updated_at
  before update on public.inquiries
  for each row execute function public.set_updated_at();
