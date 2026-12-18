-- PersianBearStudio CRM - 0008 activity logs (append-only)
--
-- Exactly one row per mutation, actor_id = admin_profiles.id (the Supabase
-- user). The website ingest writes one `inquiry_created` row with a NULL
-- actor (there is no admin behind a visitor submission).
--
-- `type` is plain text (not an enum) so the website-sync vocabulary can grow
-- without a type migration; the CRM only ever writes the values in
-- src/types/models.ts ActivityType.

create table if not exists public.activity_logs (
  id text primary key default public.next_ref('ACT', 'activity_ref_seq', false, 4),
  type text not null,
  actor_id uuid references public.admin_profiles (id) on delete set null,
  inquiry_id text references public.inquiries (id) on delete set null,
  customer_id text references public.customers (id) on delete set null,
  summary text not null,
  created_at timestamptz not null default now()
);

create index if not exists activity_logs_created_at_idx
  on public.activity_logs (created_at desc);

create index if not exists activity_logs_inquiry_id_idx
  on public.activity_logs (inquiry_id);

create index if not exists activity_logs_actor_id_idx
  on public.activity_logs (actor_id);

-- Append-only by design: no UPDATE/DELETE policy exists, so authenticated
-- callers cannot rewrite history (RLS default-deny, see 0010).
