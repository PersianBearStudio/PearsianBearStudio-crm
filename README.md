# PersianBearStudio CRM

Private CRM administration panel for PersianBearStudio.
**Status: release 1.0.0. Every local gate passes (build, typecheck, 108 unit
tests, 29 DB checks, CSP scan). A staging Worker is live at
<https://persianbear-crm.persianbearstudio.workers.dev> (workers.dev only, no
custom hostname, no production traffic); production is not deployed — see
[`DEPLOYMENT.md`](DEPLOYMENT.md) and [Deploy to Cloudflare](#deploy-to-cloudflare).**

The staging Worker serves the app and reaches Supabase Auth, but the CRM
database schema is **not** applied yet: migrations `0001`–`0013` still have to
be run against the Supabase project before it holds any data.

Data lives in Supabase behind a Cloudflare Worker. Authentication is real
Supabase Auth with HttpOnly cookies. There is **no mock fallback** — without a
configured project the Worker fails closed (503) instead of serving an
unauthenticated shell.

Architecture and task plan: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and
[`docs/INTEGRATION_ARCHITECTURE.md`](docs/INTEGRATION_ARCHITECTURE.md) (historical
design record; the shipped behaviour is described here and in the changelog).
What changed in this release: [`CHANGELOG.md`](CHANGELOG.md) and
[`docs/RELEASE_NOTES_v1.0.0.md`](docs/RELEASE_NOTES_v1.0.0.md).
Deployment walkthrough: [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Run it

```bash
npm.cmd ci                 # once
npm.cmd run typecheck      # astro check - TypeScript strict + .astro checking
npm.cmd run build          # production build to dist/
npm.cmd test               # node --test - Worker auth/router/handler + client unit tests
npm.cmd run test:db        # 13 migrations in WASM Postgres + RLS matrix + website trigger
npm.cmd run check:csp      # zero inline scripts/handlers in dist/, script-src 'self'
npx wrangler dev           # the real app at http://localhost:8787 (needs .dev.vars)
```

Local configuration: `copy .dev.vars.example .dev.vars` and fill in your own
project values (placeholders only in the example; `.dev.vars` is gitignored).
Plain `npm.cmd run dev` serves the pages without the Worker, so `/api/*` is
missing by design — use `wrangler dev` for anything involving data or login.

There is no demo account. Provision the first admin in Supabase
(Dashboard → Authentication → Users); the first account becomes `owner` and the
Worker only accepts the address set as `ADMIN_EMAIL`. If that account already
existed before the migrations ran, `0013_admin_profile_backfill.sql` creates its
profile (rescue step for promoting the right address: `DEPLOYMENT.md` §3).

## What exists today

| Area | Status |
| --- | --- |
| Supabase migrations `0001`–`0013` (extensions, profiles, 6 tables, RLS, website sync, profile backfill, verify) + `supabase/README.md` — lives inside this folder, so the project is self-contained | ✅ |
| WASM Postgres harness (`npm run test:db`): all migrations apply, anon/viewer/admin RLS matrix, website-trigger mapping + idempotency, system-template and append-only guards | ✅ |
| Worker (`src/worker/`): session cookies (HttpOnly/Secure/SameSite=Strict, Max-Age only when remembered), transparent refresh, HTML gating with safe `next`, login endpoint with generic failures + fail-closed config, rate limits, security headers + `Cache-Control: no-store` | ✅ |
| REST handlers for inquiries, customers, templates, communications, activity and settings: validation, conflict rules, one activity row per mutation (actor = the signed-in Supabase user), upstream failure mapping, no body leakage | ✅ |
| `SupabaseRepository` + `apiRequest` client (`src/services/supabase/`): cookie-credential calls to `/api/*`, typed `CrmError`, session-expiry redirect to `/login/?expired=1` | ✅ |
| State layer rewired to the real repository; mock repository, seed data, localStorage session and the session-guard script deleted | ✅ |
| Models in `src/types/models.ts` (all 7 entities) + `inputs.ts`; status module `src/lib/status.ts` is the only source for the 5 ids, labels, colours, order | ✅ |
| State layer: `state/store.ts` (pub/sub) + `state/crm-store.ts` (collections, load/invalidate, `lastError`) | ✅ |
| Design tokens, dark default + light theme, orange accent, Manrope bundled (no font CDN) | ✅ |
| App shell: sidebar, header (chip filled from the verified session), theme toggle, mobile drawer, 404 with no active nav | ✅ |
| Login page: generic error for every failure, rate-limit message, expiry banner, no email-existence leak | ✅ |
| Dashboard: every figure computed from records (`lib/dashboard-stats.ts`, unit-tested) | ✅ |
| Inquiry list: search, status/project filters, sort, 8-per-page pagination, URL query sync | ✅ |
| Inquiry detail: all fields, edit dialog, status control, internal notes (stored in `inquiry_notes`, latest projected at read time), communication history with honest "not sent" labels, delete confirm; compose is a deep link to `/emails/?compose=INQ-...` | ✅ |
| Customers: list (search/sort/inquiry counts) + detail (contact, inquiries, comms, editable notes) | ✅ |
| Emails (`/emails/`): Templates (search/category filter/preview/create/edit/duplicate/delete with system-template guard), Compose (inquiry datalist or manual recipient, template fill, live preview, honest "not sent" banner, saves a queued Communication), History (filters, search, honest statuses, related-inquiry links) | ✅ |
| Settings (`/settings/`): General (studio name drives the shell brand, date format drives every rendered date), Appearance (theme + density synced with the header toggle), Account (profile from the verified session + sign out), Notifications, Application information, Integrations (status probed live on every read, never hard-coded) | ✅ |
| Website sync: `0011_website_sync.sql` maps `public.orders` inserts into customer + inquiry + one activity row through a guarded trigger — **no website code change**; failure isolation into `crm_sync_failures` | ✅ |
| Density preference applied pre-paint; contrast/polish sweep (198 page/bg pairs across 9 pages × 2 themes, 0 WCAG AA failures); Escape/focus handling; no horizontal scroll at 360/768px | ✅ |
| Unit tests: `dashboard-stats`, `template-render`, `record-validation`, `inquiry-query`, `customer-query`, `format`, Worker auth/router, resource handlers — `npm.cmd test` | ✅ |

## Layering (enforced in review)

```mermaid
flowchart LR
  A["pages / components<br/>(view layer)"] --> B["state/<br/>store + crm-store + actions"]
  B --> C["services/repository.ts<br/>CrmRepository + CrmError"]
  C --> D["services/supabase/<br/>SupabaseRepository + apiRequest"]
  D --> E["Worker /api/*<br/>session + validation + activity row"]
  E --> F["Supabase PostgREST<br/>admin JWT, RLS applies again"]
```

Rules: views never touch `fetch` or storage directly — every read and write
goes through the repository; the Worker records exactly one activity row per
mutation with the actor taken from the JWT (never from the request body);
`integrations` in settings is recomputed from a live probe on every read and
is never accepted from the client; communications are always labelled as not
delivered.

## Routing & hosting

Static output, directory format (`astro.config.mjs`: `output: 'static'`,
`build.format: 'directory'`), served by the Worker through Workers Assets:

| URL | File |
| --- | --- |
| `/` | `src/pages/index.astro` → `dist/index.html` (dashboard) |
| `/login/` | `src/pages/login.astro` → `dist/login/index.html` |
| `/inquiries/` | `src/pages/inquiries/index.astro` → `dist/inquiries/index.html` |
| `/inquiries/view/` | `src/pages/inquiries/view.astro` → `dist/inquiries/view/index.html` |
| `/customers/` | `src/pages/customers/index.astro` → `dist/customers/index.html` |
| `/customers/view/` | `src/pages/customers/view.astro` → `dist/customers/view/index.html` |
| `/emails/` | `src/pages/emails.astro` → `dist/emails/index.html` |
| `/settings/` | `src/pages/settings.astro` → `dist/settings/index.html` |
| any unknown | `src/pages/404.astro` → `dist/404.html` |
| `/api/*` | Worker handlers (`src/worker/handlers/`) |

Detail views use query params (`/inquiries/view/?id=INQ-2026-0004`) so new
records never require a rebuild. List pages sync their filters to the query
string (`/inquiries/?status=pending_review`); `/emails/` accepts
`?compose=INQ-...` and `?tab=templates|compose|history`.

The Worker serves every HTML and API response itself (session gate,
`Cache-Control: no-store`, security headers); fingerprinted assets are served
from the edge with `public/_headers`. **Production is not deployed** — the only
deployment so far is the staging Worker above; see `DEPLOYMENT.md`.

## Deploy to Cloudflare

The CRM is a **static Astro build served by a Cloudflare Worker with Assets**
(`wrangler.toml`: `main = "src/worker/index.ts"`, `[assets] directory = "./dist"`).
It is **not** a Pages project — the Worker must run first on HTML and `/api/*`
so it can gate sessions, set security headers and enforce rate limits.

Two ways to ship it, both targeting the Worker name **`persianbear-crm`**
(Cloudflare requires the dashboard Worker name to equal the `name` in
`wrangler.toml`, or the build fails):

| | Command | When |
| --- | --- | --- |
| From your machine | `npm.cmd run build` then `npx wrangler deploy` | one-off / manual |
| From GitHub (CI) | Workers Builds runs the commands below on every push to `main` | the normal path |

**Workers Builds settings** (Cloudflare dashboard → Workers & Pages →
`persianbear-crm` → Settings → Builds → Connect):

| Setting | Value |
| --- | --- |
| Repository | this repository, branch `main` |
| Root directory | `/` (the repo root — `wrangler.toml` lives here) |
| Build command | `npm ci && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Output directory | `dist/` (produced by the build, served via the `ASSETS` binding) |
| Caching | enabled (`npm ci` is reproducible from `package-lock.json`) |

**Required configuration on the Worker** — names only, never values:

| Name | Kind |
| --- | --- |
| `SUPABASE_URL` | non-secret var (`https://<project-ref>.supabase.co`) |
| `SUPABASE_PUBLISHABLE_KEY` | secret (`npx wrangler secret put SUPABASE_PUBLISHABLE_KEY`) |
| `ADMIN_EMAIL` | secret (`npx wrangler secret put ADMIN_EMAIL`) |
| `ASSETS` | binding, from `[assets]` |
| `AUTH_RATE_LIMITER` | binding, from `[[ratelimits]]` (5 / 60 s) |
| `API_RATE_LIMITER` | binding, from `[[ratelimits]]` (120 / 60 s) |

The Worker **must never** receive the Supabase secret/service-role key: it
forwards the signed-in admin's own session token to PostgREST, so RLS applies a
second time. Without `ADMIN_EMAIL`, `SUPABASE_URL` or the publishable key the
Worker fails closed with `503` instead of serving an unauthenticated shell.

Keep the CRM separate from the main website: it is its own Worker with its own
secrets, its own `wrangler.toml` and its own repository. Full walkthrough,
rollback and post-deploy checks: [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Honest limitations

- **Nothing is ever sent.** Compose saves a queued/draft Communication record;
  no email provider, SMTP, Gmail or Telegram is connected, and the status
  labels say so.
- **No live verification yet.** The Supabase migrations have not been applied
  to a real project and no admin account exists in one, so login, RLS against a
  real project, cross-device persistence and the website trigger have only been
  proven with the WASM harness and stubbed-fetch tests.
- **Website sync is trigger-based** and changes no website code; it still
  needs one live test submission before it can be called working.
- Customer contact fields are read-only by scope decision (notes are editable).

## Security (honest state)

- Authentication, authorization and data storage are real: Supabase Auth +
  HttpOnly session cookies + RLS on every table, with the Worker failing
  closed when `ADMIN_EMAIL`, `SUPABASE_URL` or the publishable key is unset.
- No secrets anywhere in this repository: `.dev.vars` is gitignored,
  `.dev.vars.example` holds placeholders only, and the client bundle carries
  no key at all (the Worker forwards it server-side).
- `public/_headers` ships a strict CSP: `script-src 'self'` only, and the
  Worker repeats it for every response it generates.
  `npm.cmd run check:csp` proves the built output has **zero inline scripts
  and zero inline event handlers** (theme bootstrap and shell behaviour are
  external files: `public/theme-init.js`, `public/shell.js`; everything else
  is bundled to `/_assets/*.js`). **Re-run it after any phase that adds page
  scripts** — if Astro inlines a small script, move it to `public/` or ask
  Alex before relaxing the CSP.
- Fonts are bundled via `@fontsource-variable/manrope`; no external font CDN,
  no network calls from the pages.
- Rate limits: 5 login attempts / 60 s per email+IP, 120 API requests / 60 s
  per admin user id (Cloudflare limits are approximate — a brake, not a
  guarantee).

## Known dependency advisories

`npm audit --omit=dev` reports **8 advisories (1 critical, 3 high, 3 moderate,
1 low)**, all reached through the direct `astro@5.18.2` dependency: astro
itself, plus build-time transitives `esbuild`, `sharp`, `svgo`/`css-what` and
`zod`/`zod-to-ts`. The only offered fix is a **breaking major upgrade to Astro
7** — deliberately not taken; `npm audit fix --force` was not run.

Why they do not apply to what this project ships:

- The deliverable is a **static build** (HTML/CSS/JS files): no SSR, no server
  runtime, and no exposed dev server (`astro preview` runs on localhost during
  development only; the Worker serves the same static files).
- The **critical** advisory is in **sharp**'s image-optimization pipeline
  (libvips AVIF/libheif parsing). This project uses no `astro:assets`,
  `<Image>`/`<Picture>` or MDX, so sharp never processes an image here.
- **esbuild**'s advisory concerns reading files through its *development
  server* on Windows; it is only ever used here as the build-time bundler,
  never as a server.
- **zod** runs at build time against our own config/content schemas, not
  against untrusted input, and is not part of the shipped bundle.
- The **astro XSS** advisories affect rendering untrusted content
  (`define:vars`, JSX/MDX spread props, server islands, transition directives,
  hydrated islands). Our pages are static and authored in this repo, there are
  no hydrated islands, and all record data is inserted with `textContent` only
  — never `innerHTML`.

Upgrade path: when a future phase moves to Astro 7 (semver-major), re-run
`npm.cmd audit` and re-verify typecheck, tests, the build and
`npm.cmd run check:csp`.
