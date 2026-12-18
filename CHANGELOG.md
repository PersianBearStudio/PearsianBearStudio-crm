# Changelog

All notable changes to the PersianBearStudio CRM are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-18

First release candidate of the production CRM. Verified locally; not deployed.

### Added

- Supabase migrations `0001`-`0013`: helper functions and reference sequences, `admin_profiles` with an `auth.users` insert trigger, `customers`, `inquiries` (status enum, source, `website_order_id`), append-only `inquiry_notes`, `email_templates` with exactly 7 system templates, `communications`, append-only `activity_logs`, `crm_settings`, row-level security with `is_crm_admin()`, website order ingest trigger + `crm_sync_failures` + backfill helpers + `crm_integration_status`, and a verification script.
- `0013_admin_profile_backfill.sql`: idempotent backfill that creates a profile for accounts that existed before the migrations ran (earliest account becomes `owner`, later ones `viewer`).
- Cloudflare Worker (`src/worker/`): session-gated HTML serving, HttpOnly/Secure/SameSite=Strict cookies, transparent refresh with rotation, same-origin + `X-CRM-Request` guard, fail-closed configuration, login and API rate limits, security headers and `Cache-Control: no-store`.
- REST handlers for auth, inquiries, customers, templates, communications, activity and settings with validation, one activity row per mutation (actor from the verified token), and generic error responses that do not leak internals.
- `SupabaseRepository` and `apiRequest` client: the UI talks only to same-origin `/api/*`; local mock repository, seed data, localStorage session and the session-guard script were removed.
- `public/shell.js` and `public/theme-init.js` as external scripts; zero inline scripts or inline handlers in the built output.
- WASM Postgres database harness (`npm run test:db`) covering 13 migrations, role matrix, trigger mapping, idempotency and failure isolation.
- Release documentation: `docs/RELEASE_NOTES_v1.0.0.md`, this changelog, and a self-contained `docs/` copy of the architecture records.

### Changed

- Archived `supabase/` inside the application folder so the project is self-contained; database check script points at `supabase/migrations`.
- Header/maintenance cleanup: removed unused `roleLabel()` helper.
- `README.md` and `DEPLOYMENT.md` updated for release 1.0.0 and self-contained links.

### Security

- Closed a privilege-escalation path in `0010_rls.sql`: removed table-wide `UPDATE` on `admin_profiles` for `authenticated` and granted only `display_name`, `avatar_initials`, `last_login_at`; a viewer can no longer promote their own `role`.
- Closed an open redirect in `src/pages/login.astro` and `src/worker/router.ts`: reject backslashes and control characters, resolve against a sentinel/current origin, require the same origin, and reject login paths as destinations.
- `next_ref()` now requires a CRM admin session when called with end-user claims and accepts only allowlisted sequence names.
- `crm_integration_status` is a `security_invoker` view gated by `is_crm_admin()`, so viewers and anon receive no row.
- Regression checks added to `scripts/db-check.mjs` for self-promotion, sequence minting, viewer view access, backfill behaviour with and without `public.orders`.
- Standardized `.gitignore` to cover `.wrangler/` local dev state.

### Known limitations

- Live end-to-end scenarios (real Supabase sign-in, RLS against the hosted project, cross-device persistence, website submission) have not been run; they need the owner's Supabase project (migrations `0001`–`0013` applied, one admin account). Nothing is deployed to production.
- No outbound communication provider is connected: compose saves a queued record clearly labelled "not sent".
- `npm audit --omit=dev` reports 8 advisories through `astro@5.18.2` (1 critical, 3 high, 3 moderate, 1 low); the only fix offered is a breaking Astro 7 upgrade, deferred and documented in `README.md`.
- Website sync depends on the live `public.orders` schema matching the website Worker; the trigger is guarded and failures are logged to `crm_sync_failures`.
- Rate limits are approximate and per Cloudflare location.
