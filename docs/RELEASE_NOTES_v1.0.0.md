# PersianBearStudio CRM - Release Notes v1.0.0

Release date: 2026-12-18
Status: **release-ready package, verified locally, not deployed.**

## What this release is

Version 1.0.0 is the production integration of the CRM: a static Astro 5 admin
panel served behind a Cloudflare Worker, backed by Supabase Auth and Postgres
with row-level security. The website needs no code change: a guarded database
trigger on `public.orders` turns website submissions into CRM customers and
inquiries.

## Inspection summary

- Project root: `persianbear-crm/` (self-contained; `supabase/`, `scripts/`,
  `src/`, `public/`, `docs/` all inside it).
- 79 TypeScript / Astro files checked, 13 SQL migrations, 108 unit tests,
  29 database checks, 9 built HTML pages.
- No `.dev.vars` present; `.dev.vars.example` contains placeholders only.
- No `eyJ...` tokens, Supabase secret keys, API keys or passwords in shipped
  source. The admin email appears only in tests and documentation.
- No TODO/FIXME markers in source. No inline scripts or inline event handlers
  in the built output.
- Local storage is used only for the theme/density preference; no session data
  is stored in the browser.

## Release-blocking issues resolved before packaging

| # | Issue | Fix |
| --- | --- | --- |
| 1 | Viewer could update own `admin_profiles.role` to `owner` (RLS table-wide UPDATE) | `0010_rls.sql` revokes table UPDATE and grants only `display_name`, `avatar_initials`, `last_login_at`; regression check added |
| 2 | Open redirect via `/\evil.com` in login `next` handling | Backslash/control-character rejection + origin resolution + login-path rejection in both `login.astro` and `worker/router.ts`; unit tests added |
| 3 | Admin account created before migrations had no profile row | `0013_admin_profile_backfill.sql` + verification cases; rescue SQL documented in `DEPLOYMENT.md` |
| 4 | `next_ref()` usable by viewer; `crm_integration_status` readable by viewers | Admin-session + allowlist guard in `0001` (effective after `0010`); `security_invoker` view gated by `is_crm_admin()` |
| 5 | `supabase/` lived outside the app folder | Moved inside the project; docs and script paths updated |
| 6 | Unused `roleLabel()` helper plus minor doc inaccuracies | Removed; docs corrected (migration range, deploy command, release links) |

## Verification evidence (run 2026-12-18 on this machine)

| Gate | Result |
| --- | --- |
| `npm.cmd test` | 108 passed, 0 failed, exit 0 |
| `npm.cmd run test:db` | 29 passed, 0 failed, exit 0; all 13 migrations apply both with and without `public.orders` |
| `npm.cmd run typecheck` | 79 files: 0 errors, 0 warnings, 0 hints, exit 0 |
| `npm.cmd run build` | 9 pages built, exit 0 |
| `npm.cmd run check:csp` | 9 HTML files, 49 script tags, 0 inline scripts, 0 inline handlers, `script-src 'self'`, exit 0 |
| `npm.cmd audit --omit=dev` | 8 advisories through `astro@5.18.2` (1 critical, 3 high, 3 moderate, 1 low), documented; fix requires Astro 7 major upgrade |

## What is included in the Drive package

- `Source Code/`: complete tested source tree without dependencies, build
  cache or dev state, plus a zip of the same tree.
- `Final Release/`: the release package - the project with its freshly built
  `dist/`, ready for `wrangler deploy` once the owner supplies secrets and
  approves deployment.
- `Builds/`: the production `dist/` build output (zip) and checksums.
- `Documentation/`: README, DEPLOYMENT, CHANGELOG, these release notes,
  architecture records, database README and checksum manifest.
- `Backups/`: baseline copy of the v1.0.0 source archive and a note.

## Remaining issues / what only the owner can do

These are not code defects left unfixed; they need live accounts or decisions:

1. **Apply migrations** `0001`-`0013` to the owner's Supabase project and run
   `0012_verify.sql` (see `DEPLOYMENT.md` section 3).
2. **Create the admin account** `persianbearstudio@gmail.com` in Supabase with a
   private password (never shared in chat), and disable public sign-ups.
3. **Provide Worker secrets** `ADMIN_EMAIL`, `SUPABASE_PUBLISHABLE_KEY` and the
   non-secret `SUPABASE_URL` via `.dev.vars` / `wrangler secret put`.
4. **Approve deployment** (not done; nothing is published). After deployment,
   run the live checks in `DEPLOYMENT.md` sections 3 and 7: real login, wrong
   password refusal, protected-page redirects, reload persistence, logout
   revocation, a real website submission appearing as an inquiry + customer +
   one activity row, second-device visibility, and empty `crm_sync_failures`.
5. **Optional backfill** of historical website orders: dry-run count first,
   import only with approval.
6. **Dependency advisories**: the Astro 5.18.2 transitive advisories have no
   non-breaking fix; schedule the Astro 7 upgrade separately.
