-- PersianBearStudio CRM - 0003 customers
--
-- `email` is plain text with a unique lower(email) index: the website sync
-- matches existing customers case-insensitively on that index.

create table if not exists public.customers (
  id text primary key default public.next_ref('CUS', 'customer_ref_seq', false, 4),
  full_name text not null,
  email text not null,
  phone text,
  company_name text,
  website text,
  location text,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists customers_email_key
  on public.customers (lower(email));

create index if not exists customers_company_name_idx
  on public.customers (company_name);

create index if not exists customers_created_at_idx
  on public.customers (created_at desc);

create or replace trigger customers_set_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();
