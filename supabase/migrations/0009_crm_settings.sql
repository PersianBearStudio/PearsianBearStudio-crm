-- PersianBearStudio CRM - 0009 settings (single row)
--
-- One row (id = 1) holds the three STORED preference groups: general,
-- appearance and notifications.
--
-- `integrations` is deliberately NOT a claim: the API handler recomputes
-- Supabase / Website API / Gmail / Telegram status on every read (from a
-- real probe, see DEPLOYMENT.md) and overwrites whatever the client sent.
-- The column exists only so a future stored note has a home; it is always
-- written as '{}'.

create table if not exists public.crm_settings (
  id smallint primary key default 1 check (id = 1),
  general jsonb not null default '{
    "studioName": "PersianBearStudio",
    "contactEmail": "studio@persianbearstudio.com",
    "timezone": "Europe/Warsaw",
    "dateFormat": "D MMM YYYY"
  }'::jsonb,
  appearance jsonb not null default '{
    "theme": "dark",
    "density": "comfortable"
  }'::jsonb,
  notifications jsonb not null default '{
    "emailOnNewInquiry": true,
    "dailyDigest": true,
    "telegramAlerts": false
  }'::jsonb,
  integrations jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace trigger crm_settings_set_updated_at
  before update on public.crm_settings
  for each row execute function public.set_updated_at();

insert into public.crm_settings (id) values (1)
on conflict (id) do nothing;
