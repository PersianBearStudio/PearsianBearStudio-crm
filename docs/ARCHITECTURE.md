# PersianBearStudio CRM — Architecture & Implementation Plan

**Owner:** Alex (architecture, integration, approval) · **Implementer:** Daniel · **Review:** James · **Test:** Sophia
**Location:** `C:\Users\User\OpenBot\Shared\crm\persianbear-crm` — new, independent project. The public site repo is read-only reference and must not be modified.

## 0. Phase 1 inspection (done)

| Checked | Finding |
|---|---|
| Framework | Astro `^5.18.2`, `output: 'static'`, TypeScript strict (`astro/tsconfigs/strict`), Node 22 (`.node-version`) |
| Runtime | Cloudflare Worker `src/worker.ts` serves `dist/` via the `ASSETS` binding, adds CSP/HSTS headers, handles `POST /api/inquiry` (Supabase insert + Telegram) |
| UI | One marketing page, 14 components, `tokens.css` (dark `#101114`, elevated `#18191d`, accent `#f07835`, Manrope via `@fontsource-variable/manrope`), self-hosted fonts, CSP `self` only |
| CRM status | **None.** No admin UI, sidebar, light theme, mock data layer, or auth. Nothing to reuse except the palette, font choice, and inquiry field names |
| Reuse | Design tokens, Manrope, `INQUIRY_PROJECT_TYPES` and inquiry field vocabulary from `src/lib/inquiry.ts` (so future website→CRM import maps 1:1) |
| Do not reuse | The site's Worker, Supabase/Telegram code, SEO/sitemap setup, motion/cursor effects |

**Decision:** standalone Astro 5 + TypeScript static app, no UI framework, no server runtime. All data client-side behind a repository interface.

## 1. Stack and non-negotiables

- Astro 5.x static, TypeScript strict, vanilla TS + CSS custom properties. **No React/Vue/Svelte/Tailwind.** Only deps: `astro`, `@astrojs/check` + `typescript` (dev), `@fontsource-variable/manrope`.
- No network calls, no secrets, no real integrations. Mock email is labelled "recorded locally — not delivered".
- `npm run typecheck` and `npm run build` must pass at every handoff. On this machine use `npm.cmd` (the `npm.ps1` shim is blocked by execution policy).
- Private app: `<meta name="robots" content="noindex,nofollow">` + `public/robots.txt` disallow all.

## 2. Folder structure

```
persianbear-crm/
├─ astro.config.mjs        # output:'static', build.format:'directory', trailingSlash:'ignore'
├─ tsconfig.json           # extends astro/tsconfigs/strict, noUncheckedIndexedAccess
├─ package.json            # dev / build / preview / typecheck / check (astro check)
├─ public/_headers         # CSP + security headers (Cloudflare Pages)
├─ public/robots.txt  public/favicon.svg
└─ src/
   ├─ types/        models.ts (all 7 entities + unions) · database.ts (CrmDatabase, SCHEMA_VERSION) · inputs.ts (create/update payloads)
   ├─ lib/          status.ts · dashboard.ts · inquiry-query.ts · customer-query.ts · template-render.ts · validation.ts · activity.ts · format.ts · guards.ts   (pure functions, no DOM, no storage)
   ├─ data/seed/    inquiries.ts · customers.ts · templates.ts · communications.ts · activity.ts · settings.ts · admin.ts · index.ts → buildSeedDatabase()
   ├─ services/     repository.ts (CrmRepository interface + getRepository()) · auth.ts (AuthService interface)
   │                mock/mock-repository.ts · mock/storage.ts (only file touching localStorage db) · mock/latency.ts · mock/mock-auth.ts
   │                adapters/README.md (Supabase/Gmail mapping notes, no code)
   ├─ state/        store.ts (tiny typed pub/sub) · crm-store.ts (session, settings, theme, toasts, cached collections) · toast.ts
   ├─ ui/           dom.ts (el() builder, textContent only) · modal.ts · table.ts (sort/paginate) · form.ts (field errors, dirty state)
   ├─ components/   shell/ (Sidebar, Header, MobileDrawer, ThemeToggle, PageHeader, ToastHost)
   │                ui/ (Button, Badge, Card, StatCard, DataTable, Pagination, Field, Select, Dialog, EmptyState, Skeleton, Tabs, Dropdown, ConfirmDialog)
   │                dashboard/ · inquiries/ · customers/ · emails/ · communications/ · settings/
   ├─ layouts/      BaseLayout.astro (head, pre-paint theme script, fonts) · AppLayout.astro (guard + shell)
   ├─ scripts/      theme.ts · shell.ts · pages/{dashboard,inquiries-list,inquiry-detail,customers,customer-detail,emails,settings,login}.ts
   ├─ pages/        index.astro · login.astro · inquiries/index.astro · inquiries/view.astro · customers/index.astro · customers/view.astro · emails.astro · settings.astro · 404.astro
   └─ styles/       tokens.css · base.css · layout.css · utilities.css
```

**Dependency direction (enforced in review):** `pages/components/scripts → state → services → lib → types`. Never upward. `lib` never imports `services`, `state`, or DOM.

## 3. Data models (`src/types/models.ts`)

IDs are human-readable and stable: `INQ-2026-0001`, `CUS-0001`, `TPL-001`, `COM-0001`, `ACT-0001`, `USR-001`. Dates are ISO-8601 UTC strings; all rendering goes through `lib/format.ts`.

```ts
type InquiryStatus = 'pending_review'|'in_progress'|'awaiting_customer'|'resolved'|'closed';
type ThemePreference = 'dark'|'light'|'system';
type Role = 'owner'|'admin'|'viewer';

AdminUser   { id, name, email, role, avatarInitials, createdAt, lastLoginAt|null }
Inquiry     { id, fullName, email, companyName|null, projectType, projectDescription, targetAudience,
              currentWebsiteUrl|null, customerProblem, expectedTimeline, budget, additionalDetails|null,
              status: InquiryStatus, internalNotes, submittedAt, updatedAt, customerId|null }
Customer    { id, fullName, email, phone|null, companyName|null, website|null, location|null,
              notes, createdAt, updatedAt }            // inquiries linked by Inquiry.customerId (single source of truth)
EmailTemplate { id, name, category:'inquiry'|'proposal'|'follow_up'|'outcome'|'general',
              subject, body, isSystem, createdAt, updatedAt }   // variables derived from body via template-render.ts
Communication { id, inquiryId, customerId|null, channel:'email'|'note'|'call', direction:'outbound'|'inbound',
              recipientEmail, subject, body, templateId|null,
              status:'draft'|'queued'|'sent'|'failed', sentAt|null, createdAt }
ActivityLog { id, type:'inquiry_created'|'inquiry_updated'|'status_changed'|'note_added'|'inquiry_deleted'
              |'customer_created'|'customer_updated'|'email_drafted'|'template_created'|'template_updated'
              |'template_deleted'|'settings_updated'|'auth_sign_in'|'auth_sign_out',
              actorId, inquiryId|null, customerId|null, summary, createdAt }
CRMSettings { general:{studioName,contactEmail,timezone,dateFormat}, appearance:{theme:ThemePreference,density:'comfortable'|'compact'},
              notifications:{emailOnNewInquiry,dailyDigest,telegramAlerts},   // stored only, UI says "not connected"
              integrations:{supabase,gmail,telegram,websiteApi: {status:'not_connected'}} }
CrmDatabase { schemaVersion, adminUsers, inquiries, customers, templates, communications, activity, settings }
```

Validation lives in `lib/validation.ts` (email pattern, required fields, length caps mirroring `INQUIRY_LIMITS`, URL check). Forms call it; services re-check before write.

## 4. Status system — exact mapping (`src/lib/status.ts` is the only source)

| id | Label | Token / colour | Badge style |
|---|---|---|---|
| `pending_review` | Pending review | `--status-pending` `#e0a33e` | amber dot + soft amber fill |
| `in_progress` | In progress | `--status-progress` `#f07835` | accent dot + accent-soft fill |
| `awaiting_customer` | Awaiting customer | `--status-awaiting` `#5b9cf0` | blue dot + blue-soft fill |
| `resolved` | Resolved | `--status-resolved` `#46b17b` | green dot + green-soft fill |
| `closed` | Closed | `--status-closed` `#8a8b91` | grey dot + neutral fill |

Export `INQUIRY_STATUSES`, `STATUS_META: Record<InquiryStatus,{label,colorVar,description,order}>`, `isInquiryStatus(v): v is InquiryStatus`, `STATUS_FILTER_OPTIONS` (All + 5, in that order), `statusLabel()`. **No new identifiers, no labels or hex values in components.** Status change writes inquiry + `ActivityLog(status_changed)` atomically in the repository and re-renders every subscribed view.

## 5. Persistence, services, state

- `CrmRepository` (all async, so a Supabase adapter is drop-in): `listInquiries(query?)`, `getInquiry`, `createInquiry`, `updateInquiry`, `updateInquiryStatus`, `deleteInquiry`, `listCustomers`, `getCustomer`, `createCustomer`, `updateCustomer`, `listTemplates`, `createTemplate`, `updateTemplate`, `duplicateTemplate`, `deleteTemplate`, `listCommunications(filter)`, `createCommunication`, `listActivity({limit, inquiryId?})`, `getSettings`, `updateSettings`, `resetDatabase`.
- Errors: `CrmError` with `code: 'not_found'|'validation'|'storage'|'conflict'`. UI maps codes to inline messages/toasts; never a raw stack.
- `mock/storage.ts`: keys `pbs.crm.v1.db`, `pbs.crm.session`, `pbs.crm.theme`. Envelope `{schemaVersion, data}`; unknown/older version → `buildSeedDatabase()` and log a migration notice. Wrap every read/write in try/catch; on quota/private-mode failure fall back to in-memory store and show a persistent "changes will not survive reload" banner. `resetDatabase()` restores the seed from Settings → General.
- `mock/latency.ts`: 120–220 ms deterministic delay on reads/writes so loading/skeleton states are real, disabled under `?fast=1` for testing.
- Every mutation appends an `ActivityLog` row and bumps `updatedAt` in the same repository call.
- `state/store.ts`: `createStore<T>(initial)` with `get/set/subscribe`; `crm-store.ts` holds `session`, `settings`, `toasts`, and collection caches with `load/invalidate`. Page scripts subscribe and patch their region; no full-page re-render loops.
- Seed: 16 inquiries spanning ~8 months and all five statuses, 10 customers (some with 2–3 inquiries, some with one), ~20 communications tied to inquiry/customer ids, ~25 activity rows, 7 templates with the exact required names and all five placeholders (`{{customer_name}}`, `{{customer_email}}`, `{{project_type}}`, `{{inquiry_id}}`, `{{company_name}}`). Deterministic (no `Math.random()` at seed time), internally consistent dates/ids.

## 6. Auth isolation (mock, honest)

`AuthService { signIn(email,password,remember): Promise<AuthResult>; signOut(); getSession(); onChange(cb) }`; `MockAuthService` accepts the demo admin (`admin@persianbearstudio.com` / `demo1234`, shown as a hint on the login page), stores `{userId, issuedAt, expiresAt}` only — never the password — in `localStorage` when "remember" is on, else `sessionStorage`. 5 failed attempts → 30 s lockout. `lib/guards.ts` `requireSession()` redirects to `/login?next=…` and returns the `AdminUser`; `AppLayout` calls it before shell render. README states plainly: this is a UI gate, not security; nothing sensitive is bundled.

## 7. Theming and design system

- `tokens.css`: port the site palette, extend with `--status-*`, semantic surfaces, spacing (4pt), radii, shadows, z-index, durations; `[data-theme="light"]` overrides only colour tokens (light bg `#f7f5f1`, panel `#ffffff`, text `#1b1c20`, border `#e2ded6`, accent unchanged).
- Dark is the default when nothing is stored; `system` follows `prefers-color-scheme`.
- Pre-paint script in `BaseLayout` `<head>` (inline, CSP-safe): read `pbs.crm.theme`, resolve, set `documentElement.dataset.theme` + `style.colorScheme` before first paint → zero flash. `scripts/theme.ts` handles toggle + persistence + `meta[name=theme-color]`.
- Layout: fixed sidebar 248 px (collapsible to 72 px ≥1280 px), sticky header 64 px, content max 1440 px, dense tables, 14 px base. Mobile <900 px: off-canvas drawer with focus trap, ESC close, scroll lock, backdrop.

## 8. Routing and deployment

- Real static routes (`build.format: 'directory'`): `/`, `/login`, `/inquiries/`, `/inquiries/view/`, `/customers/`, `/customers/view/`, `/emails/`, `/settings/`.
- **Detail views use a query parameter**, not a path segment: `/inquiries/view?id=INQ-2026-0004`, `/customers/view?id=CUS-0003`. This keeps every page statically generated (no `getStaticPaths` that would miss newly created records), deep-linkable, and refresh-safe with **no SPA fallback or rewrite rules**.
- Tabs/sections use query params (`/emails/?tab=templates`, `/settings/?section=integrations`); the page script reads them and keeps the URL in sync.
- Deploy target: **Cloudflare Pages** (`dist/`), `public/_headers` with `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'` + HSTS/nosniff/referrer policy. Alternative documented in README: Worker + `ASSETS` binding like the site, separate worker name. No adapter, no SSR, no functions. Deploy only on explicit user approval.

## 9. Guardrails for Daniel (review checklist)

1. No new dependencies, no UI framework, no CSS library. Ask Alex first.
2. `localStorage` only inside `services/mock/storage.ts`; everything else uses `getRepository()`.
3. No record data or mock arrays inside `.astro` files, components, or inline page scripts.
4. No `innerHTML`/`set:html` with record or user text; build DOM with `ui/dom.ts` (`textContent`). Static SVG/icons only.
5. Status values/labels/colours only from `lib/status.ts`.
6. Every visible control works, or is `disabled` with a visible reason ("Not connected yet"). No decorative dead buttons.
7. Every async view implements loading (skeleton), empty, and error states; destructive actions use `ConfirmDialog` and are undoable only where stated.
8. Mutations go through the repository (never mutate arrays directly) and produce an activity entry.
9. Strict TS: no `any`, no `@ts-ignore`, no non-null `!` without a comment; explicit return types on exported functions.
10. Page scripts stay thin (wiring + rendering); filtering, stats, sorting, and placeholder substitution live in `lib/`.
11. Accessible by default: labels tied to inputs, `aria-live` for toasts, focus-visible rings, keyboard-operable menus/dialogs, contrast ≥4.5:1 in both themes.
12. Do not touch the marketing site, do not add credentials, do not deploy/push.

## 10. Ordered tasks for Daniel

| # | Step | Owns |
|---|---|---|
| 1 | Scaffold + config, scripts, `_headers`, robots, README stub. Install with `npm.cmd install` | `package.json`, `astro.config.mjs`, `tsconfig.json`, `.gitignore`, `public/*`, `README.md` |
| 2 | Design system: tokens (dark + light), base, layout, utilities | `src/styles/*` |
| 3 | Models, database types, status module, validation, formatting | `src/types/*`, `src/lib/status.ts`, `validation.ts`, `format.ts` |
| 4 | Seed dataset + `buildSeedDatabase()` (16 inquiries, 10 customers, 7 templates, comms, activity, settings, admin) | `src/data/seed/*` |
| 5 | Repository interface, mock repository, storage, latency, mock auth, store, toasts | `src/services/**`, `src/state/*` |
| 6 | Base + App layouts, pre-paint theme, sidebar/header/drawer, theme toggle, UI primitives, login page + guard | `src/layouts/*`, `src/components/shell/*`, `src/components/ui/*`, `src/pages/login.astro`, `src/scripts/theme.ts`, `shell.ts`, `login.ts`, `src/lib/guards.ts` |
| 7 | Dashboard: stats from data, status distribution, monthly trend, recent inquiries, recent activity, quick actions | `src/pages/index.astro`, `src/lib/dashboard.ts`, `src/components/dashboard/*`, `src/scripts/pages/dashboard.ts` |
| 8 | Inquiry list: search, status/project filters, sort, pagination, row actions, empty state | `src/pages/inquiries/index.astro`, `src/lib/inquiry-query.ts`, `src/components/inquiries/*`, `scripts/pages/inquiries-list.ts` |
| 9 | Inquiry detail: full record, edit form, status changer, internal notes, delete confirm, communication panel, email quick actions | `src/pages/inquiries/view.astro`, `src/components/inquiries/detail/*`, `src/components/communications/*`, `scripts/pages/inquiry-detail.ts` |
| 10 | Customers list + detail with linked inquiries, project and communication history, notes, edit | `src/pages/customers/*`, `src/lib/customer-query.ts`, `src/components/customers/*`, `scripts/pages/customers.ts`, `customer-detail.ts` |
| 11 | Emails: templates CRUD + duplicate, placeholder rendering with preview and unknown-variable warning, compose (recipient/subject/body/template), mock send → Communication + activity, history list | `src/pages/emails.astro`, `src/lib/template-render.ts`, `src/components/emails/*`, `scripts/pages/emails.ts` |
| 12 | Settings: general, appearance (theme + density), account, template link, notification prefs (non-functional, labelled), app info, integrations all `not_connected`, reset demo data | `src/pages/settings.astro`, `src/components/settings/*`, `scripts/pages/settings.ts` |
| 13 | Polish + verification: responsive pass 360/768/1280/1600, a11y pass, 404, README (run commands, demo credentials, architecture summary, "mock only" notice), `typecheck` + `build` green | all of the above, `src/pages/404.astro` |

Phase mapping: 1–6 = brief Phase 2 (foundation), 7–10 = Phase 3, 11 = Phase 4, 12–13 = Phase 5. Steps 7–8 can start once 6 is reviewed; 9 depends on 8's list/query helpers; 10 depends on 5–6.

## 11. Risks and decisions log

- **Static + client data**: pages render a skeleton then hydrate from the repository; accepted for a private admin app. Detail views are query-param based so new records need no rebuild.
- **localStorage is per browser/profile**; mock data resets on storage clear or another device. Documented, with a reset button.
- **Auth is cosmetic** until Supabase lands; no real secrets or PII beyond the fictional seed records.
- **Future adapters**: `services/adapters/` documents the mapping (inquiries table ↔ `Inquiry`, templates ↔ `EmailTemplate`, Gmail send ↔ `Communication`, website `POST /api/inquiry` fields ↔ `Inquiry`). Swapping the repository must require zero changes in pages/components.
- Cloudflare Pages `_headers` needs the CSP to allow Astro's inline scripts (`'unsafe-inline'` for `script-src`) or the theme pre-paint breaks. Verified in build output.
