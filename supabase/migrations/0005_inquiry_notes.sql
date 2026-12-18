-- PersianBearStudio CRM - 0005 inquiry notes
--
-- `inquiry_notes` is canonical: getInquiry returns the newest note body as
-- `internalNotes`, and saving notes appends a row. That gives the brief's
-- notes table plus an audit trail without changing the UI. There is no
-- duplicated `internal_notes` column on inquiries.

create table if not exists public.inquiry_notes (
  id text primary key default public.next_ref('NOTE', 'note_ref_seq', false, 4),
  inquiry_id text not null references public.inquiries (id) on delete cascade,
  body text not null,
  author_id uuid references public.admin_profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists inquiry_notes_inquiry_created_idx
  on public.inquiry_notes (inquiry_id, created_at desc);
