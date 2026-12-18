# PersianBearStudio CRM — Deployment

Everything below is written for the **real** integration: Supabase (database +
auth) behind a Cloudflare Worker that serves the static Astro build and the
`/api/*` surface. A Cloudflare account and API token are available, but the
Supabase migrations have **not** been applied to a live project and no admin
account exists there, so every step marked **GATED** still needs the owner.

Architecture, review notes and the phase plan:
[`docs/INTEGRATION_ARCHITECTURE.md`](docs/INTEGRATION_ARCHITECTURE.md).

**Rule of thumb: nothing is ever deployed, pushed or rotated without the owner's explicit approval.**

---

## 1. What runs where

| Piece | Location | Change needed |
| --- | --- | --- |
| Public website | Worker `pearsianbearstudio` (own repo/copy, own domain) | **None** for the primary sync path — inquiries reach the CRM through a database trigger on `public.orders` |
| CRM | Worker `persianbear-crm` (this repo) + Workers Assets serving `dist/` | New deploy |
| Database | Supabase project | Migrations `0001`–`0013` + one admin account |

Two Workers, two deploys, two domains. The CRM never holds the Supabase
**secret** key: it forwards the admin's own session token to PostgREST, so RLS
applies a second time on every read and write.

---

## 2. Configuration reference

| Name | Kind | Where | Purpose |
| --- | --- | --- | --- |
| `SUPABASE_URL` | non-secret | `wrangler.toml` `[vars]` or `.dev.vars` | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | secret | `wrangler secret put` / `.dev.vars` | publishable (anon) key, sent as `apikey` |
| `ADMIN_EMAIL` | secret | `wrangler secret put` / `.dev.vars` | the one allowlisted admin address; **fail closed (503) when unset** |
| `AUTH_RATE_LIMITER` | binding | `wrangler.toml` `[[ratelimits]]` | 5 login attempts / 60 s per email+IP |
| `API_RATE_LIMITER` | binding | `wrangler.toml` `[[ratelimits]]` | 120 API requests / 60 s per admin user id |
| `ASSETS` | binding | `wrangler.toml` `[assets]` | serves `dist/` |

Local configuration lives in `.dev.vars` (gitignored). Copy the placeholders
from [`.dev.vars.example`](.dev.vars.example) — never commit real values, and
never put a real value in the example file.

The Supabase **secret** key (`sb_secret_…` / `service_role`) is used only by
the website Worker and by manual SQL. It must never be added to this repo, this
Worker, or any client bundle.

---

## 3. One-time database setup — **GATED**

```bash
# From the project root (persianbear-crm/ - supabase/ now lives inside it):
# apply every migration in order, then the verification migration
supabase db push                       # or: psql "$SUPABASE_DB_URL" -f supabase/migrations/0001_...sql (in order)
psql "$SUPABASE_DB_URL" -f supabase/migrations/0012_verify.sql
```

Then create the first admin account (Dashboard → Authentication → Users →
Add user, email confirmed ON). The `admin_profiles` row is created by trigger;
the **first** account becomes `owner`, every later one `viewer`, and the Worker
additionally refuses anything that is not `ADMIN_EMAIL`.

**Account created before the migrations?** `0013_admin_profile_backfill.sql`
runs with the rest and creates any missing profile rows (earliest account =
owner, everyone else = viewer; safe to re-run). **Rescue step** — if the
backfill gave `owner` to the wrong address (sign-ups were open and a stranger
registered first), promote your real admin address yourself (labelled, idempotent):

```sql
update public.admin_profiles p
   set role = 'owner', updated_at = now()
  from auth.users u
 where p.id = u.id
   and lower(u.email) = lower('YOUR_ADMIN_EMAIL_HERE');
```

Probes afterwards (both **GATED**, they need the real project):

```bash
psql "$SUPABASE_DB_URL" -f supabase/tests/rls.sql \
     -v admin_sub='<owner uuid>' -v viewer_sub='<viewer uuid>'
# optional backfill of pre-existing website orders - dry run first, and only
# with approval (test rows may exist):
psql "$SUPABASE_DB_URL" -c "select public.crm_backfill_pending_count();"
```

---

## 4. Local development (no deploy, no live project needed for the UI shell)

```bash
npm.cmd ci                      # once
copy .dev.vars.example .dev.vars   # then fill in your project values
npm.cmd run build
npx wrangler dev                # http://localhost:8787
```

`wrangler dev` is the only honest local run: `npm.cmd run dev` (plain Astro)
serves the pages without the Worker, so `/api/*` and the session gate are
missing and every data load fails by design — there is no mock fallback.

---

## 5. Verification (all credential-free)

| Command | What it proves |
| --- | --- |
| `npm.cmd test` | Worker auth/router/handler tests + client unit tests (node --test) |
| `npm.cmd run test:db` | all 13 migrations apply in WASM Postgres; anon/viewer/admin RLS matrix; website trigger mapping + idempotency |
| `npm.cmd run typecheck` | `astro check` over pages and Worker |
| `npm.cmd run build` | 9 pages, external scripts only |
| `npm.cmd run check:csp` | zero inline scripts/handlers in `dist/`, `script-src 'self'` intact |
| `npx wrangler dev` + manual probes | 401/302 gating, cookie flags, Origin rejection, 429, `Cache-Control: no-store` |

---

## 6. Deploy — **GATED: owner approval required**

```bash
npm.cmd run build
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler secret put ADMIN_EMAIL
npx wrangler deploy                # publishes the Worker + dist/ (owner action)
```

Before the first deploy, confirm with the owner:

1. the Supabase project URL and publishable key are the intended ones;
2. `ADMIN_EMAIL` matches the account created in step 3;
3. the custom domain (or the `*.workers.dev` preview name) is acceptable;
4. the optional website rate-limit change (Phase 5b) is **not** wanted unless
   explicitly requested — it needs a website redeploy.

### Via GitHub — Workers Builds (the normal path)

The repository is meant to be connected to Cloudflare so every push to `main`
builds and deploys itself. Cloudflare dashboard → Workers & Pages →
`persianbear-crm` → Settings → Builds → Connect, then:

| Setting | Value |
| --- | --- |
| Repository / branch | this repo / `main` |
| Root directory | `/` |
| Build command | `npm ci && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Output directory | `dist/` (built, then served through the `ASSETS` binding) |

The **Worker name in Cloudflare must equal `name` in `wrangler.toml`
(`persianbear-crm`)** or the build fails — Cloudflare checks this explicitly.
Secrets are configured once on the Worker with `wrangler secret put` and are
inherited by every subsequent build; they are never written into the repo, the
build command or a build environment variable.

Build history and logs: Worker → Deployments → View build history (retained
90 days). A production-branch build creates a version; preview builds target
non-`main` branches and get their own Preview URL, so a staging check never
touches production traffic.

### Rollback

- Worker: `npx wrangler versions list` → `npx wrangler rollback` (or redeploy
  the previous known-good commit; `dist/` is reproducible from source).
- Database: migrations are additive and idempotent (`if not exists`,
  `create or replace`); there is no destructive migration in `0001`–`0013`.
  To undo the website trigger only:
  `drop trigger if exists crm_orders_ingest on public.orders;`
- Website: untouched by this plan, so no website rollback exists.

---

## 7. After deploy — live checks (GATED)

1. Authorized login works; wrong password and a non-admin account both get the
   same generic `401` (never reveals whether the email exists).
2. Unauthenticated visits to `/`, `/inquiries/`, `/settings/` → `302 /login/`;
   the API answers `401 session_expired`.
3. Refresh keeps the session (transparent token refresh + `Set-Cookie`);
   logout clears cookies, revokes the refresh token, and Back shows no data.
4. A website submission appears in the CRM as an inquiry with a customer, one
   `inquiry_created` activity row and a bumped dashboard count.
5. An edit survives a reload and is visible from a second device.
6. A forged/non-admin session reads nothing (RLS), and a rate-limit burst
   returns `429` with `Retry-After`.
7. `select * from public.crm_sync_failures;` is empty after the test
   submission.

---

## 8. Honest limitations

- **Gmail and Telegram are not connected.** Compose/History store records and
  label them "not sent"; nothing is delivered.
- **Website sync is unverified live** until step 4 above passes on the real
  project (the trigger itself is covered by `npm run test:db`).
- **Live E2E, deployment and any secret handling are credential-gated** and
  have not been performed.
