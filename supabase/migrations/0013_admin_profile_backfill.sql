-- PersianBearStudio CRM - 0013 admin profile backfill
--
-- Review note (James): the profile row is normally created by the
-- auth.users insert trigger (0002). If the admin account already existed
-- in the Supabase dashboard BEFORE these migrations ran, or the account
-- was deleted and re-added in an order that skips the trigger, there is no
-- admin_profiles row: is_crm_admin() stays false and the first admin gets
-- refusals on every query even though the Worker allowlist passes.
--
-- This backfill is idempotent - it only inserts rows for auth.users that
-- do not have one yet - and follows exactly the same rule as 0002: while
-- no profile exists at all, the EARLIEST account becomes `owner` and every
-- later one `viewer`. If sign-ups were open and the wrong account is
-- earliest, use the labelled rescue statement in DEPLOYMENT.md to promote
-- the real admin address.

insert into public.admin_profiles (id, email, display_name, role, avatar_initials)
select
  u.id,
  u.email,
  coalesce(nullif(split_part(u.email, '@', 1), ''), 'Administrator'),
  case
    when not exists (select 1 from public.admin_profiles)
      and u.id = (
        select x.id from auth.users x
        where x.email is not null
        order by x.created_at asc, x.id asc
        limit 1
      )
      then 'owner'
    else 'viewer'
  end,
  upper(left(coalesce(nullif(split_part(lower(u.email), '@', 1), ''), 'a'), 2))
from auth.users u
where u.email is not null
  and not exists (select 1 from public.admin_profiles p where p.id = u.id)
on conflict (id) do nothing;
