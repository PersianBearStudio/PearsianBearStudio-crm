-- PersianBearStudio CRM - 0001 extensions & helpers
-- Applied with `supabase db push` or pasted into the Supabase SQL editor.
--
-- Deliberately NO citext: the admin/customer email uniqueness rules use a
-- plain `text` column plus a unique index on `lower(email)`. That keeps the
-- schema free of an extension whose install location we cannot verify from
-- here (review note 2: correctness first).
--
-- Helpers are SECURITY DEFINER with a pinned search_path so the reference
-- generator and the updated_at trigger never depend on the caller's
-- search_path and never recurse into application tables.

-- ---------------------------------------------------------------------------
-- Shared sequences behind the human-readable reference ids
-- (INQ-2026-0001, CUS-0001, TPL-001, COM-0001, ACT-0001, NOTE-0001).
-- Counters are intentionally NOT reset yearly: a 2027 reference continues
-- the same counter (accepted trade-off documented in README.md).
-- ---------------------------------------------------------------------------
create sequence if not exists public.inquiry_ref_seq;
create sequence if not exists public.customer_ref_seq;
create sequence if not exists public.template_ref_seq;
create sequence if not exists public.communication_ref_seq;
create sequence if not exists public.activity_ref_seq;
create sequence if not exists public.note_ref_seq;

-- ---------------------------------------------------------------------------
-- next_ref(prefix, sequence, include_year, pad)
--   next_ref('INQ', 'inquiry_ref_seq', true, 4)     -> INQ-2026-0001
--   next_ref('CUS', 'customer_ref_seq', false, 4)   -> CUS-0001
--   next_ref('TPL', 'template_ref_seq', false, 3)   -> TPL-001
-- ---------------------------------------------------------------------------
create or replace function public.next_ref(
  p_prefix text,
  p_sequence_name text,
  p_include_year boolean default false,
  p_pad integer default 4
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next bigint;
  v_width integer := greatest(coalesce(p_pad, 1), 1);
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
begin
  if p_prefix is null or p_sequence_name is null then
    raise exception 'next_ref requires a prefix and a sequence name';
  end if;

  -- Review note (James): when a real end-user JWT is present, only a CRM
  -- admin may mint reference numbers, so a viewer cannot burn sequences.
  -- Internal definer paths (auth trigger, website ingest, backfill,
  -- migrations) carry no claims or a claim without a user id and are
  -- unaffected. is_crm_admin() arrives in 0010; plpgsql resolves it at
  -- first call, not at creation time. Nested IFs: never rely on AND
  -- evaluation order when the later operand casts the earlier one.
  if v_claims <> '' then
    if (v_claims::jsonb ->> 'sub') is not null then
      if not public.is_crm_admin() then
        raise exception 'next_ref requires a CRM admin session' using errcode = '42501';
      end if;
    end if;
  end if;

  -- Allowlist: only this CRM's own sequences may ever be consumed, even
  -- by an admin, so a typo or a forged sequence name fails loudly.
  if p_sequence_name not in (
    'customer_ref_seq', 'inquiry_ref_seq', 'note_ref_seq',
    'template_ref_seq', 'communication_ref_seq', 'activity_ref_seq'
  ) then
    raise exception 'next_ref: sequence % is not allowlisted', p_sequence_name
      using errcode = '42501';
  end if;

  execute format('select nextval(%L)', p_sequence_name) into v_next;
  if p_include_year then
    return p_prefix || '-' || to_char(now(), 'YYYY') || '-' || lpad(v_next::text, v_width, '0');
  end if;
  return p_prefix || '-' || lpad(v_next::text, v_width, '0');
end;
$$;

revoke all on function public.next_ref(text, text, boolean, integer) from public, anon;
grant execute on function public.next_ref(text, text, boolean, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- updated_at maintenance (used by every table's BEFORE UPDATE trigger).
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon;
grant execute on function public.set_updated_at() to authenticated, service_role;
