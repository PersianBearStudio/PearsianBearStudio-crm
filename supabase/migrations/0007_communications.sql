-- PersianBearStudio CRM - 0007 communications (email history)
--
-- Nothing here is ever delivered: compose saves `queued`/`draft` and the UI
-- labels it honestly. `sent_at` is only set for a row that genuinely
-- represents an already-happened event.

do $$
begin
  if not exists (select 1 from pg_type where typname = 'communication_channel' and typnamespace = 'public'::regnamespace) then
    create type public.communication_channel as enum ('email', 'note', 'call');
  end if;
  if not exists (select 1 from pg_type where typname = 'communication_direction' and typnamespace = 'public'::regnamespace) then
    create type public.communication_direction as enum ('outbound', 'inbound');
  end if;
  if not exists (select 1 from pg_type where typname = 'communication_status' and typnamespace = 'public'::regnamespace) then
    create type public.communication_status as enum ('draft', 'queued', 'sent', 'failed');
  end if;
end $$;

create table if not exists public.communications (
  id text primary key default public.next_ref('COM', 'communication_ref_seq', false, 4),
  inquiry_id text not null references public.inquiries (id) on delete cascade,
  customer_id text references public.customers (id) on delete set null,
  channel public.communication_channel not null,
  direction public.communication_direction not null,
  recipient_email text not null,
  subject text not null,
  body text not null,
  template_id text references public.email_templates (id) on delete set null,
  status public.communication_status not null default 'queued',
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists communications_inquiry_created_idx
  on public.communications (inquiry_id, created_at desc);

create index if not exists communications_customer_created_idx
  on public.communications (customer_id, created_at desc);

create index if not exists communications_channel_idx
  on public.communications (channel);
