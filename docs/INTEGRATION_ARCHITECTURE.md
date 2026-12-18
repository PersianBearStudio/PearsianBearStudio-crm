# PersianBearStudio CRM — Production Integration Architecture

**Status:** Phase 1 plan, credential-free. Nothing here is live until the user supplies a Supabase project and approves deploy.
**Owner:** Alex · **Implements:** Daniel · **Reviews:** James · **Tests:** Sophia
**Builds on:** `ARCHITECTURE.md` (UI/layering) and the finished CRM at `C:\Users\User\OpenBot\Shared\crm\persianbear-crm`.

## 0. What changes, in one line

Keep the UI and page structure; replace the localStorage repository and demo auth behind the existing interfaces with a Supabase-backed Worker API, add SQL migrations with RLS, and let the existing website inquiry flow feed the CRM through a database trigger so the website Worker needs no code change.

Non-goals this round: Gmail sending, Telegram changes, UI redesign, Astro 7 upgrade, multi-admin roles beyond the single allowlisted owner.

## 1. Verified facts this plan relies on

| Fact | Evidence |
|---|---|
| CRM layers: `pages/scripts → state → services → lib → types`; `CrmRepository` + `AuthService` interfaces exist; `getRepository()` lives in `services/mock/mock-repository.ts` | source read |
| CRM ships strict CSP `script-src 'self'` with zero inline script bodies; three external bootstrap files in `public/` | `public/_headers`, dist scan |
| 43 node tests cover pure libs only (`dashboard-stats`, `format`, `template-render`, `record-validation`, `inquiry-query`, `customer-query`); none import seed data | `src/lib/*.test.ts` |
| IDs are display strings (`INQ-2026-0001`, `CUS-0001`, `TPL-001`, `COM-0001`, `ACT-0001`); only the mock repo generates them; no view parses them | source grep |
| Website Worker inserts into `public.orders` via PostgREST with `SUPABASE_URL` + `SUPABASE_SECRET_KEY`, then notifies Telegram; `/api/inquiry` is same-origin checked, validated in `src/lib/inquiry.ts` | `src/worker.ts` |
| `orders` insert columns: `full_name, email, project_type, short_description, company, audience, current_url, problem, launch_timeframe, budget, additional_details` | Worker insert body |
| Cloudflare `_headers` does **not** apply to Worker-generated responses; with `run_worker_first` the Worker must set headers itself | Cloudflare docs, Headers page |
| Workers Assets supports `run_worker_first` as a route array and `not_found_handling = "404-page"` | Cloudflare docs, Binding page |
| Rate limit binding: `[[ratelimits]] name/namespace_id` + `[ratelimits.simple] limit/period`, `env.B.limit({key}) → {success}`, approximate and **per Cloudflare location**; period 10 or 60 s | Cloudflare docs, Rate Limiting |
| Supabase Auth REST: `POST /auth/v1/token?grant_type=password` `{email,password}`; `grant_type=refresh_token` `{refresh_token}`; `GET /auth/v1/user` with Bearer; `POST /auth/v1/logout` | GoTrue README (supabase/auth) |
| Website README mentions Resend, but the shipped code uses Supabase + Telegram. Trust the code, not that README | archive inspection |

## 2. Hosting topology

```mermaid
flowchart LR
  V["Visitor"] --> W["Website Worker<br/>persianbearstudio"]
  W -->|"INSERT public.orders"| DB[("Supabase Postgres")]
  DB -->|"AFTER INSERT trigger"| DB
  A["Admin browser"] --> C["CRM Worker<br/>persianbear-crm"]
  C -->|"static HTML/CSS/JS"| AS["ASSETS binding"]
  C -->|"REST + user JWT"| DB
  C -->|"/auth/v1/*"| SU["Supabase Auth"]
  DB --- SU
```

**Two Workers, separate deploys and domains.** Website stays as it is (trigger path). CRM gets its own Worker with Workers Assets.

- `persianbear-crm/wrangler.toml`: `main = "src/worker/index.ts"`, `[assets] directory = "./dist"`, `binding = "ASSETS"`, `not_found_handling = "404-page"`, and `run_worker_first = ["/api/*", "/", "/login", "/login/*", "/inquiries/*", "/customers/*", "/emails/*", "/settings/*"]` so HTML and API pass through the Worker; fingerprinted assets are served directly from the edge with `_headers`.
- Worker sets its own security headers on every response it returns (HTML redirects, HTML pages, JSON, 401/429). `_headers` remains the source for asset responses only. Both carry the same CSP: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`.
- Same origin for UI and API: no CORS headers, no preflight. Every `/api/*` request checks `Origin` against the request host (plus `ALLOWED_ORIGINS` for localhost dev) and requires `X-CRM-Request: 1` on mutations; mismatches get 403 before auth.
- No Cloudflare Pages, no adapter, no SSR. This preserves the existing "Worker + Assets" architecture.
- Optional hardening after Phase 6: serve HTML only through the Worker session check (already in the route list) and cache nothing user-specific (`Cache-Control: no-store` on HTML).

## 3. Website working copy and inquiry sync

**Working copy:** Daniel extracts the archive to `C:\Users\User\OpenBot\Shared\website\persianbearstudio` and initialises a local git repo (first commit = pristine archive) so any website diff is reviewable. The zip stays the source of truth.

**Chosen sync: database trigger, zero website code change.**

- Migration `0011_website_sync.sql` creates `public.crm_ingest_order()` (`security definer`, `search_path = public, pg_temp`) and an `AFTER INSERT` trigger on `public.orders`, guarded by `to_regclass('public.orders') is not null` so the migration is a no-op if the table lives elsewhere.
- Mapping: `full_name→full_name`, `email→email`, `project_type→project_type`, `short_description→project_description`, `company→company_name`, `audience→target_audience`, `current_url→current_website_url`, `problem→customer_problem`, `launch_timeframe→expected_timeline`, `budget→budget`, `additional_details→additional_details`, `NEW.id→website_order_id`. Only these columns are referenced, all proven to exist by the current Worker insert.
- Customer: find by `lower(email)`; insert if absent; update `updated_at` and fill empty company name on repeat. Inquiry: insert with `status='pending_review'`, `source='website'`, `website_order_id` unique → idempotent on retry. Activity: one `inquiry_created` row with `actor_id = null` and summary `Website inquiry <ref> received from <name>.`
- Failure isolation: the whole ingest runs inside `BEGIN … EXCEPTION WHEN OTHERS THEN insert into crm_sync_failures(order_id, payload, error) … RETURN NEW; END`. A CRM problem can never fail the visitor's submission or roll back the `orders` row. `crm_sync_failures` is admin-readable and drives a small "N failed syncs" note in Settings.
- Backfill: `crm_backfill_orders(p_limit int default 500)` inserts missing rows from `orders` in `created_at` order; dry-run count first, run only with user approval (test rows may exist). Activity rows are generated for backfilled records with a "backfilled" summary.
- Telegram and `/api/inquiry` behaviour are untouched. `orders` remains the website's record; the CRM is a derived, richer view.
- Fallback if the trigger is impossible (table in another schema, or owned by another service): add `POST /rest/v1/rpc/ingest_website_inquiry` with execute granted to `service_role` only, and change the website Worker to call it after the `orders` insert (still best-effort, still 200 for the visitor). This needs a website redeploy and is Phase 5b only if needed.
- Optional low-risk website hardening (separate, after sync is proven): add an `INQUIRY_RATE_LIMITER` binding (5 per 60 s per `cf-connecting-ip` + path) to the website Worker and a 429 response. Requires redeploying the website; user decides.

## 4. Authentication design

**Model:** Supabase Auth email+password, single allowlisted admin `persianbearstudio@gmail.com`, no signup route, no demo credentials in the bundle. Tokens live in **HttpOnly cookies**, never in JS or localStorage.

Endpoints (all on the CRM Worker, same origin):

| Endpoint | Behaviour |
|---|---|
| `POST /api/auth/login` | Rate limit → `POST {SUPABASE_URL}/auth/v1/token?grant_type=password` with `apikey: <publishable>`. On success compare `user.email` to `ADMIN_EMAIL` (case-insensitive). Mismatch: revoke that session via `/logout`, return generic 401. Set cookies, upsert `last_login_at`, write `auth_sign_in` activity. Return `{user}` only, never tokens. |
| `POST /api/auth/logout` | Write `auth_sign_out`, `POST /auth/v1/logout` with the access token, clear all cookies. Always returns 204. |
| `GET /api/auth/session` | Verify access token (refresh if needed), return `{user, expiresAt}` from `admin_profiles`. 401 `session_expired` when no valid session. |
| `POST /api/auth/refresh` | Optional explicit refresh; the middleware also refreshes transparently. |

**Cookies:** `__Host-crm_at` (access token, `Secure; HttpOnly; SameSite=Strict; Path=/`, Max-Age = `expires_in`), `crm_rt` (refresh token, `Secure; HttpOnly; SameSite=Strict; Path=/api`, Max-Age 7 days with "remember me", otherwise a session cookie). No token or email in localStorage. `theme-init.js` keeps only the theme/density keys; `session-guard.js` is deleted.

**Server verification:** every protected request calls `GET /auth/v1/user` with the access token (authoritative signature/expiry check) and requires the returned email to equal `ADMIN_EMAIL`. `ADMIN_EMAIL` unset → 503 and no access (fail closed). Then PostgREST is called with the **user's** token, so RLS applies a second time. The CRM Worker never holds the secret key.

**Refresh/expiry:** middleware treats a missing/expired access token as "try refresh"; refresh failure clears cookies and returns 401. HTML navigation with no valid session is a 302 to `/login/` from the Worker (server-side, before paint). API 401 `session_expired` makes the client redirect to `/login/?expired=1` with an honest "Your session expired, sign in again" message.

**Rate limiting:** `AUTH_RATE_LIMITER` 5/60 s keyed `login:<lowercased email>:<sha256(cf-connecting-ip)>`; `API_RATE_LIMITER` 120/60 s keyed by admin user id. 429 includes `Retry-After` and a generic message. Supabase Auth also rate-limits upstream. Documented limitation: Cloudflare limits are approximate and per location; they are a brake, not a guarantee.

**Login page states:** idle, loading (button disabled, `aria-busy`), field validation, invalid credentials (generic, never says which field), rate limited (wait message), network/offline ("cannot reach the server, check your connection"), session expired banner, signed-in redirect. Remove the demo box, "Fill demo credentials", and all "mock/simulated" copy.

**Provisioning:** user creates the admin in Supabase Dashboard → Authentication → Users with a strong password (never shared with agents or chat). Signups disabled in the project. Migration `0002` installs an `auth.users` insert trigger: first profile becomes `owner`, later users `viewer`; RLS only admits `owner|admin`.

## 5. API surface and repository replacement

New `SupabaseRepository implements CrmRepository` in `src/services/supabase/`, calling `/api/*` with `credentials: 'same-origin'` and `X-CRM-Request: 1`. Method-for-method mapping:

| Repository method | HTTP |
|---|---|
| `listInquiries(query)` / `getInquiry` | `GET /api/inquiries?q&status&type&sort&order` / `GET /api/inquiries/:id` |
| `createInquiry` / `updateInquiry` / `deleteInquiry` | `POST /api/inquiries` / `PATCH /api/inquiries/:id` / `DELETE /api/inquiries/:id` |
| `updateInquiryStatus` | `PATCH /api/inquiries/:id` `{status}` (DB validates enum) |
| notes (via `updateInquiry.internalNotes`) | `PATCH /api/inquiries/:id` routes the text to `inquiry_notes` |
| `listCustomers` / `getCustomer` / `createCustomer` / `updateCustomer` | `GET/POST /api/customers`, `GET/PATCH /api/customers/:id` |
| `listTemplates` / `createTemplate` / `updateTemplate` / `duplicateTemplate` / `deleteTemplate` | `GET/POST /api/templates`, `PATCH/DELETE /api/templates/:id`, `POST /api/templates/:id/duplicate` |
| `listCommunications` / `createCommunication` | `GET/POST /api/communications` |
| `listActivity` / `recordAuthActivity` | `GET /api/activity`; auth rows are written by the auth endpoints |
| `getSettings` / `updateSettings` | `GET/PUT /api/settings` |
| `resetDatabase` | removed from the interface and UI |
| `isPersistent` | removed; persistence is guaranteed by the server |

Worker internals: `src/worker/{index,env,router,http,auth,supabase}.ts` + `handlers/*` per resource. Keep handlers as pure `(request, env, deps) => Response` functions with an injectable `fetch` so node tests can run them with a stub Supabase. Reuse `src/lib/record-validation.ts` for server-side validation (it is DOM-free), plus size/content-type/JSON guards and PostgREST filter escaping.

Error contract: `{ ok:false, error:{ code, message, fields? } }` with `invalid_credentials | rate_limited | session_expired | forbidden | validation_failed | not_found | conflict | upstream_unavailable | server_error`. Never pass through Supabase bodies or stacks; log server-side with no passwords/tokens. Client maps codes to inline messages and toasts. Extend `CrmErrorCode` with `unauthorized | rate_limited`.

Factory: move `getRepository()` into `services/repository.ts` returning the Supabase implementation; `state/*` keeps importing only from there. `state/session.ts` uses the new `AuthService` client; `state/actions.ts` drops `recordSignIn` (server writes it) and the mock import.

**Demo removal (production runtime):** delete `src/services/mock/**`, `src/data/seed/**`, `public/session-guard.js`, the `?fast=1` latency path, the login demo box/autofill, the "Restore demo data" control and endpoint, `seedAdminUsers` imports in Header/Settings/session, and mock wording in emails/settings. Keep `theme-init.js` (appearance only), the theme/density storage keys, and all pure libs/tests. `StorageBanner` becomes a connection-error banner driven by `lastError`, not localStorage.

## 6. Database

Migrations live in `C:\Users\User\OpenBot\Shared\crm\persianbear-crm\supabase\migrations\` (versioned with the app, so the project folder is self-contained), applied with the Supabase CLI (`npx supabase db push`) or pasted into the SQL editor by the user.

| File | Contents |
|---|---|
| `0001_extensions_helpers.sql` | `citext`, `set_updated_at()`, `next_ref(prefix, seq, include_year)` |
| `0002_admin_profiles.sql` | table + `auth.users` insert trigger (first = owner) |
| `0003_customers.sql` | table, unique email, `updated_at` trigger |
| `0004_inquiries.sql` | enum `inquiry_status`, table, FKs, indexes, `updated_at` trigger |
| `0005_inquiry_notes.sql` | append-only notes, FK cascade |
| `0006_email_templates.sql` | table, category enum, 7 system rows |
| `0007_communications.sql` | table, enums, FKs |
| `0008_activity_logs.sql` | append-only log, enums |
| `0009_crm_settings.sql` | single-row settings + defaults |
| `0010_rls.sql` | `is_crm_admin()`, enable RLS, policies, grants, revokes |
| `0011_website_sync.sql` | ingest function, guarded trigger, `crm_sync_failures`, backfill function |
| `0012_verify.sql` | optional assertions (see §9) |

**IDs:** keep text primary keys equal to the display reference so the UI and routes do not change. `id text primary key default next_ref('INQ', 'inquiry_ref_seq', true)` → `INQ-2026-0001`; customers `CUS-0001`; templates `TPL-001`; communications `COM-0001`; activity `ACT-0001`. Sequences do not reset yearly (a 2027 reference continues the counter); this is accepted for one studio and noted. No uuid migration, no view changes.

Core columns (exact names snake_case):

```sql
admin_profiles(id uuid pk references auth.users on delete cascade, email citext unique not null,
  display_name text not null, role text not null default 'viewer' check (role in ('owner','admin','viewer')),
  avatar_initials text not null default 'A', created_at timestamptz default now(), updated_at timestamptz default now(),
  last_login_at timestamptz)

customers(id text pk, full_name text not null, email citext unique not null, phone text, company_name text,
  website text, location text, notes text not null default '', created_at, updated_at)

inquiries(id text pk, customer_id text references customers(id) on delete set null,
  full_name text not null, email citext not null, company_name text, project_type text not null,
  project_description text not null, target_audience text not null default '', current_website_url text,
  customer_problem text not null default '', expected_timeline text not null default '', budget text not null default '',
  additional_details text, status inquiry_status not null default 'pending_review',
  source text not null default 'crm' check (source in ('website','crm')),
  website_order_id text unique, submitted_at timestamptz not null default now(), updated_at timestamptz not null default now())

inquiry_notes(id text pk, inquiry_id text not null references inquiries(id) on delete cascade,
  body text not null, author_id uuid references admin_profiles(id) on delete set null, created_at timestamptz default now())

email_templates(id text pk, name text not null, category template_category not null, subject text not null,
  body text not null, is_system boolean not null default false, created_at, updated_at)

communications(id text pk, inquiry_id text not null references inquiries(id) on delete cascade,
  customer_id text references customers(id) on delete set null, channel communication_channel not null,
  direction communication_direction not null, recipient_email text not null, subject text not null, body text not null,
  template_id text references email_templates(id) on delete set null, status communication_status not null,
  sent_at timestamptz, created_at timestamptz default now())

activity_logs(id text pk, type text not null, actor_id uuid references admin_profiles(id) on delete set null,
  inquiry_id text references inquiries(id) on delete set null, customer_id text references customers(id) on delete set null,
  summary text not null, created_at timestamptz default now())

crm_settings(id smallint pk default 1 check (id = 1), general jsonb not null, appearance jsonb not null,
  notifications jsonb not null, integrations jsonb not null, updated_at timestamptz default now())

crm_sync_failures(id bigint generated always as identity pk, order_id text, payload jsonb, error text,
  created_at timestamptz default now())
```

**Indexes:** `inquiries(status)`, `inquiries(submitted_at desc)`, `inquiries(customer_id)`, `inquiries(website_order_id)` unique, `customers(lower(email))` via citext unique, `communications(inquiry_id, created_at desc)`, `inquiry_notes(inquiry_id, created_at desc)`, `activity_logs(created_at desc)`, `activity_logs(inquiry_id)`, `email_templates(category)`.

**Notes decision:** `inquiry_notes` is canonical. `getInquiry` returns the latest note body as `internalNotes`; saving a note inserts a row. This gives the brief's notes table plus an audit trail without adding UI. No duplicated `internal_notes` column.

**RLS:** enable on every table. Helper `public.is_crm_admin()` (`security definer`, pinned `search_path`, `auth.uid()` + role in owner/admin), granted only to `authenticated`. Policies: full CRUD for admins on customers/inquiries/communications/templates/settings (template delete additionally `and not is_system`); select+insert only on notes and activity; no update/delete on activity; select on `crm_sync_failures`. `revoke all on all tables in schema public from anon` and no anon policies. Website sync functions are `security definer`, `revoke execute from public, anon, authenticated`, `grant execute to service_role`.

**Seed:** only `crm_settings` defaults and the 7 named system templates (Inquiry Received Confirmation, Request for More Information, Project Proposal, Project Follow-Up, Project Accepted, Project Rejected, General Customer Response) with the five placeholders. No demo inquiries, customers, communications or activity rows in production.

**Settings integrations:** computed at read time, not stored as a claim: Supabase `connected`, Website API `connected` when the sync trigger exists, Gmail/Telegram `not_connected`. The stored jsonb keeps general/appearance/notifications only.

## 7. Security checklist (acceptance criteria)

- No secret in the client bundle: only the publishable key, and only server-side in the Worker. Secret key stays with the website Worker and manual SQL, never in the CRM Worker.
- Every `/api/*` request: Origin check, `X-CRM-Request` on mutations, Supabase token verification, email allowlist, then RLS with the user token. Deny by default.
- Validation on both sides (shared pure validators), max body size, `Content-Type: application/json`, JSON parse guard, escaped PostgREST filters, no dynamic SQL from input.
- Safe errors and logs: no credentials, tokens, emails or Supabase bodies in responses/logs; generic login failure; 429 with `Retry-After`.
- Cookies HttpOnly/Secure/SameSite=Strict; no tokens in localStorage; logout revokes refresh tokens.
- Headers on every Worker response; CSP unchanged; `no-store` on HTML/API; `X-Frame-Options`/`frame-ancestors` kept.
- RLS tested directly with the publishable key: no JWT → no rows; non-admin JWT → no rows; admin JWT → rows.
- `.dev.vars` gitignored, `.dev.vars.example` placeholders only, `wrangler secret put` for secrets, no `.env` committed.
- Dependency stance unchanged: no new runtime deps beyond `wrangler` (dev) and optional `@electric-sql/pglite` (dev, see §9); Astro advisories remain documented, no force upgrade.

## 8. File touch list

**New:** `wrangler.toml`, `src/worker/*` (entry, env, router, http, auth, supabase, handlers), `src/services/supabase/*`, `supabase/migrations/*`, `supabase/tests/rls.sql`, `supabase/README.md`, `.dev.vars.example`, `DEPLOYMENT.md`, `scripts/check-inline-scripts.mjs`, optional `scripts/db-test.mjs`.

**Modified:** `src/services/repository.ts` (factory + error codes), `src/services/auth.ts` (client contract), `src/state/{crm-store,session,actions,theme}.ts`, `src/pages/login.astro`, `src/pages/settings.astro`, `src/pages/emails.astro` (wording), `src/pages/inquiries/view.astro` (notes call), `src/components/shell/Header.astro`, `src/components/shell/Sidebar.astro` (studio name source), `src/components/ui/StorageBanner.astro`, `src/layouts/BaseLayout.astro` (drop guard script), `public/_headers` (unchanged CSP, comment update), `package.json`, `README.md`, `tsconfig.json` (worker types if needed).

**Deleted:** `src/services/mock/**`, `src/data/seed/**`, `public/session-guard.js`, demo box markup/script in login, reset-demo UI, mock wording.

**Website:** none for the primary path. Optional Phase 5b: `src/worker.ts` (RPC fallback or rate limit) + `wrangler.toml`.

## 9. Verification without live credentials

Local, now:

1. `npm.cmd test` for pure libs + new tests: cookie parse/serialize, error mapping, allowlist decision, request guards, repository HTTP mapping (stub `fetch`), Worker handler tests with fake `env` and a fake Supabase fetch. Target: existing 43 stay green.
2. `npm.cmd run typecheck` (Astro + Worker), `npm.cmd run build`, and an automated zero-inline-script scan (`scripts/check-inline-scripts.mjs`) on `dist/` plus a header assertion script against `wrangler dev` output.
3. Migration syntax check: `npx supabase db lint` if the CLI can run offline, otherwise a documented SQL review. Optional `@electric-sql/pglite` harness (`npm run test:db`) to execute migrations in WASM Postgres with `auth` schema/`auth.uid()` stubs; treat as best-effort because Supabase-specific roles/triggers may not emulate exactly. Do not block the phase on it.
4. `wrangler dev` with fake env: verify 401s, redirects, cookie flags, Origin rejection, rate-limit 429, and that static assets keep the CSP. This is local only; no live Supabase.

Live, needs the user's project (Phase 6/7 gate): the 10 brief scenarios — authorized login; wrong password; unauthenticated page/API; refresh keeps session; logout kills it (and Back does not show data); website submission; inquiry appears with customer + activity + dashboard count; edit persists after reload; second device sees the same data; non-admin/forged session gets nothing. Plus RLS probes, rate-limit burst, expired-token refresh, and a `crm_sync_failures` check.

## 10. Phases, owners, gates

| Phase | Work | Owner | Gate |
|---|---|---|---|
| 1 | Inspection + this plan | Alex | done |
| 2 | Migrations 0001–0012, RLS, seed templates/settings, SQL verification script, provisioning doc | Daniel, review James | Files ready credential-free; **applying needs user Supabase** |
| 3 | Worker auth endpoints, cookies, HTML guard, login page, session/expiry/rate limit, demo removal in auth | Daniel | Local handler tests green; live login after Phase 2 applied |
| 4 | Supabase repository + API handlers, state/session rewiring, remove mock/seed/reset/latency, settings/account/integrations updates | Daniel | typecheck/build/tests; no mock imports left |
| 5 | Website trigger, `crm_sync_failures`, backfill function, optional website rate limit (5b) | Daniel | Trigger applied and one live test submission; website untouched unless 5b approved |
| 6 | Sync verification, dashboard/counts, cross-device persistence, docs (`DEPLOYMENT.md`, README) | Daniel, review James | Live E2E scenarios 6–9 |
| 7 | Security + functional test pass, RLS probes, headers, rate limits, error states | Sophia | All 10 scenarios PASS with evidence |
| 8 | Deployment prep: wrangler config, secrets list, domain, dry-run, rollback notes | Daniel, approve Alex | **User approves deploy**; nothing published before that |

## 11. What the user must provide (and never share in chat)

1. Supabase project URL (`https://<ref>.supabase.co`).
2. Publishable key (or legacy anon key).
3. Secret key (service_role or `sb_secret_…`) — entered by the user via `wrangler secret put` / local `.dev.vars`; agents must not receive it.
4. Admin user created in Supabase Dashboard → Authentication → Users for `persianbearstudio@gmail.com`, with a strong password chosen by the user; signups disabled. Password never shared.
5. Confirmation that `public.orders` is the live table (and its schema, or read-only introspection) and whether historical orders should be backfilled.
6. Cloudflare account access for deploy, the CRM hostname (e.g. `crm.persianbearstudio.com`), and explicit deploy approval.
7. A decision on the optional website rate-limit change (requires a website redeploy).

## 12. Risks and assumptions

- **Unknown live `orders` schema.** Trigger references only columns proven by the current Worker insert and is guarded by `to_regclass`. If `orders` lives outside `public` or is a view, fall back to the RPC path (website change + redeploy).
- **Key naming.** Supabase now issues publishable/secret keys while legacy anon/service_role JWTs remain. Env names: `SUPABASE_PUBLISHABLE_KEY` with `SUPABASE_ANON_KEY` fallback, `SUPABASE_SECRET_KEY` (already used by the website). Confirm at runtime against `/auth/v1/settings`.
- **Per-request Supabase `/user` verification** adds latency; acceptable for one admin. Optimisation later: JWKS local verification.
- **Rate limits are per Cloudflare location and approximate**; Supabase Auth adds its own. Not a hard global lockout.
- **`_headers` does not cover Worker responses** (confirmed). Any new route that bypasses the Worker must get headers another way.
- **Static HTML is public unless the Worker gates it.** This plan gates HTML server-side; a forged marker cookie could still fetch an empty shell, but no data, because the API and RLS enforce access.
- **Text PKs instead of uuid** trade standard practice for zero UI churn; references are non-secret and auth-gated. Revisit if multi-tenant use ever appears.
- **Local dev needs a real Supabase project** (or a staging one). There is no mock fallback by design; `astro dev` alone will show API errors. Recommended: `wrangler dev` for the full app, plus a Vite `/api` proxy if UI-only dev is needed.
- **No completion claim** until live auth, persistence and website sync are tested on the user's project; deployment stays gated on explicit approval.
