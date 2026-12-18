# PersianBearStudio CRM — database migrations

Credential-free: nothing in this folder has been applied to any project. The
files are ready to run against **your** Supabase project when you choose to.

## Files

| File | What it does |
| --- | --- |
| `0001_extensions_helpers.sql` | Reference sequences, `next_ref()` id generator, `set_updated_at()` trigger helper. No `citext` — email uniqueness uses `text` + a unique `lower(email)` index. |
| `0002_admin_profiles.sql` | `admin_profiles` table + an `auth.users` insert trigger (first account becomes `owner`, later ones `viewer`). |
| `0003_customers.sql` | `customers` table, unique `lower(email)`, `updated_at` trigger. |
| `0004_inquiries.sql` | `inquiry_status` enum, `inquiries` table (all 14 fields + `status`, `source`, `website_order_id`), indexes. |
| `0005_inquiry_notes.sql` | Append-only `inquiry_notes` (canonical store for the CRM's internal notes). |
| `0006_email_templates.sql` | `email_templates` + the **7 named system templates**. Nothing else is seeded. |
| `0007_communications.sql` | Email history enums + `communications`. |
| `0008_activity_logs.sql` | Append-only `activity_logs`. |
| `0009_crm_settings.sql` | Single-row `crm_settings` (general / appearance / notifications). |
| `0010_rls.sql` | `is_crm_admin()`, RLS on every table, policies, grants, anon revokes. |
| `0011_website_sync.sql` | `crm_sync_failures`, `crm_ingest_order_row()`, the guarded `AFTER INSERT` trigger on `public.orders`, backfill helpers, `crm_integration_status` view. |
| `0012_verify.sql` | Optional assertions — raises an exception if anything above did not land. |
| `0013_admin_profile_backfill.sql` | Idempotent profile backfill for `auth.users` rows that predate the migrations (earliest account = owner, later ones = viewer; rescue SQL in `../DEPLOYMENT.md`). |

**No demo data.** There are no seeded inquiries, customers, communications or
activity rows. Production starts with settings + 7 templates only.

## How to apply

### Option A — Supabase SQL editor (simplest)

1. Open your project → **SQL Editor**.
2. Paste each file **in order** (`0001` … `0013`) and press **Run**.
   Each file is transactional on its own; run them one at a time so a failure
   points at the right file.
3. Run `0012_verify.sql` last. It prints
   `persianbear-crm schema verification passed` or raises an exception
   naming the problem.

### Option B — Supabase CLI

```bash
cd persianbear-crm         # this folder now lives inside the app project
npx supabase init          # only if supabase/ has no config yet
npx supabase link --project-ref <your-project-ref>
npx supabase db push       # applies supabase/migrations/*.sql in order
npx supabase db lint       # optional syntax lint
```

> `npx supabase` downloads the CLI on first use. Nothing here runs against a
> project until **you** supply the project ref and are logged in.

## After applying — the three manual steps

1. **Create the admin user** (never share the password with anyone, including
   agents): **Authentication → Users → Add user** → email
   `persianbearstudio@gmail.com`, a strong password you choose, **Auto Confirm
   user** ON. The `0002` trigger creates the `owner` profile automatically; if
   the account predates the migrations, `0013` backfills it (rescue SQL to
   promote the right address is in `../DEPLOYMENT.md`).
2. **Disable sign-ups**: **Authentication → Providers → Email → disable
   "Allow new users to sign up"** (or **Settings → Auth → Disable signups**).
   The CRM has no registration path; this closes the door at Supabase too.
3. **Decide on `public.orders`**: confirm the live table name/schema and
   whether historical orders should be imported.

## Website inquiry sync (Phase 5)

The trigger is created **only if `public.orders` exists** when `0011` runs, so
applying migrations to a fresh project is safe — it is simply a no-op.

* Dry run (no writes): `select public.crm_backfill_pending_count();`
* Import history (only with approval): `select public.crm_backfill_orders(500);`
* Every failure is captured in `public.crm_sync_failures` and never breaks the
  visitor's submission.
* `select * from public.crm_integration_status;` reports whether the trigger
  is actually installed — this is what the Settings page shows, so the status
  can never be a stale claim.

## RLS quick probes (run these with the publishable key, not the secret key)

```sql
-- as anon (no JWT): expect 0 rows on every table
select count(*) from public.inquiries;

-- with a non-admin JWT: expect 0 rows
select public.is_crm_admin();          -- expect false
select count(*) from public.inquiries; -- expect 0

-- with the admin JWT: expect rows
select public.is_crm_admin();          -- expect true
select count(*) from public.inquiries; -- expect the real count
```

HTTP equivalents are listed in `../DEPLOYMENT.md`.

## Rollback

There is no automatic down-migration (deliberate: dropping production tables
should never be one command away). To undo, drop the objects explicitly in
reverse order, e.g. `drop table if exists public.crm_sync_failures cascade;`
etc., and remove the `crm_orders_ingest` trigger with
`drop trigger if exists crm_orders_ingest on public.orders;`.
