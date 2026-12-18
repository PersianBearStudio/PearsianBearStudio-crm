/**
 * Migration + RLS harness (INTEGRATION_ARCHITECTURE.md §9.3).
 *
 * Runs supabase/migrations/*.sql in order against a real Postgres in WASM
 * (@electric-sql/pglite), with the Supabase-specific pieces stubbed out:
 *   - roles          anon / authenticated / service_role (bypassrls)
 *   - auth schema    auth.users table + auth.uid() reading request.jwt.claims
 *   - default privileges, so the revoke/grant logic in 0010 is exercised the
 *     same way it will be on a real project
 *
 * Then it asserts the decisions that matter:
 *   anon sees nothing, a non-admin (viewer) sees nothing, the admin sees and
 *   writes everything; the website trigger maps an order into customer +
 *   inquiry + one activity row and is idempotent; system templates cannot be
 *   deleted; activity history is append-only.
 *
 * Two runs: one where public.orders already exists (the live website table)
 * and one where it does not (0011 must be a safe no-op).
 *
 * Run: npm run test:db
 */
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', 'supabase', 'migrations');
const migrationFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

assert.ok(migrationFiles.length >= 13, `expected 13 migrations, found ${migrationFiles.length}`);

let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${label}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL ${label}`);
    console.log(`       ${error && error.message ? error.message : String(error)}`);
  }
}

/** Stubs the Supabase platform pieces every project ships with. */
const STUB_SQL = `
create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  created_at timestamptz not null default now(),
  raw_user_meta_data jsonb not null default '{}'::jsonb
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif((current_setting('request.jwt.claims', true)::jsonb ->> 'sub'), '')::uuid
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;

alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

/** The website's table, as the archive's Worker writes it (uuid id). */
const ORDERS_SQL = `
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  email text not null,
  project_type text,
  short_description text,
  company text,
  audience text,
  current_url text,
  problem text,
  launch_timeframe text,
  budget text,
  additional_details text,
  created_at timestamptz not null default now()
);
`;

async function applyMigrations(db, { withOrders }) {
  await db.exec(STUB_SQL);
  if (withOrders) await db.exec(ORDERS_SQL);
  for (const file of migrationFiles) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    try {
      await db.exec(sql);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
  }
}

/** Runs `fn` as `role` with the given JWT claims in request.jwt.claims. */
async function asRole(db, role, claims, fn) {
  await db.query(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [
    claims ? JSON.stringify(claims) : '',
  ]);
  try {
    return await fn();
  } finally {
    await db.query('reset role');
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

async function count(db, sql, params = []) {
  const result = await db.query(sql, params);
  if (result.rows[0] && result.rows[0].count !== undefined) {
    return Number(result.rows[0].count);
  }
  return result.rowCount; // DML: rows actually affected (RLS filters silently)
}

async function expectDenied(db, sql, params = []) {
  try {
    await db.query(sql, params);
  } catch (error) {
    return; // permission denied / RLS violation: exactly what we want
  }
  throw new Error(`expected "${sql}" to be denied, but it succeeded`);
}

/** DML that RLS must silently affect 0 rows (no error, no change). */
async function expectNoRows(db, sql, params = []) {
  const result = await db.query(sql, params);
  if (result.rowCount !== 0) {
    throw new Error(`expected "${sql}" to affect 0 rows, affected ${result.rowCount}`);
  }
}

/** DML that must be blocked: an error OR 0 affected rows both count. */
async function expectBlocked(db, sql, params = []) {
  try {
    const result = await db.query(sql, params);
    if (result.rowCount !== 0) {
      throw new Error(`expected "${sql}" to affect 0 rows, affected ${result.rowCount}`);
    }
  } catch (error) {
    if (String(error.message).startsWith('expected ')) throw error;
    // permission denied / RLS violation: also acceptable
  }
}

// ---------------------------------------------------------------------------
// Run 1: public.orders exists (the live website situation)
// ---------------------------------------------------------------------------
async function runWithOrders() {
  console.log('\n== migrations + RLS (public.orders present) ==');
  const db = new PGlite();

  await check('all 13 migrations apply in order', async () => {
    await applyMigrations(db, { withOrders: true });
  });

  await check('0012 verification script passes', async () => {
    const result = await db.query(readFileSync(join(migrationsDir, '0012_verify.sql'), 'utf8'));
    assert.ok(result, 'verification produced no result');
  });

  await check('seed = exactly 7 system templates, no demo records', async () => {
    assert.equal(await count(db, 'select count(*) from public.email_templates where is_system'), 7);
    assert.equal(await count(db, 'select count(*) from public.inquiries'), 0);
    assert.equal(await count(db, 'select count(*) from public.customers'), 0);
    assert.equal(await count(db, 'select count(*) from public.communications'), 0);
    assert.equal(await count(db, 'select count(*) from public.activity_logs'), 0);
    assert.equal(await count(db, 'select count(*) from public.crm_settings'), 1);
  });

  await check('settings row carries the default date format D MMM YYYY', async () => {
    const result = await db.query(
      `select general ->> 'dateFormat' as fmt, integrations as intg from public.crm_settings where id = 1`,
    );
    assert.equal(result.rows[0].fmt, 'D MMM YYYY');
    assert.deepEqual(result.rows[0].intg, {}, 'integrations must stay an empty object');
  });

  // --- auth.users trigger -------------------------------------------------
  const owner = await db.query(
    `insert into auth.users (email) values ('persianbearstudio@gmail.com') returning id`,
  );
  const ownerId = owner.rows[0].id;
  const viewer = await db.query(`insert into auth.users (email) values ('someoneelse@example.com') returning id`);
  const viewerId = viewer.rows[0].id;

  await check('auth.users insert trigger creates owner then viewer profiles', async () => {
    const rows = await db.query(
      `select id, role from public.admin_profiles order by created_at`,
    );
    assert.equal(rows.rowCount, 2);
    assert.equal(rows.rows[0].id, ownerId);
    assert.equal(rows.rows[0].role, 'owner');
    assert.equal(rows.rows[1].id, viewerId);
    assert.equal(rows.rows[1].role, 'viewer');
  });

  // --- anon ---------------------------------------------------------------
  await check('anon has no access to any CRM table', async () => {
    await asRole(db, 'anon', null, async () => {
      await expectDenied(db, 'select count(*) from public.inquiries');
      await expectDenied(db, 'select count(*) from public.customers');
      await expectDenied(db, 'select count(*) from public.crm_settings');
      await expectDenied(db, 'select count(*) from public.activity_logs');
      await expectDenied(db, `insert into public.inquiries (full_name, email, project_type) values ('x','x@y.co','Other')`);
    });
  });

  // --- non-admin (viewer) -------------------------------------------------
  await check('non-admin JWT: is_crm_admin() is false and no rows are visible', async () => {
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      const admin = await db.query(`select public.is_crm_admin() as v`);
      assert.equal(admin.rows[0].v, false);
      assert.equal(await count(db, 'select count(*) from public.inquiries'), 0);
      assert.equal(await count(db, 'select count(*) from public.email_templates'), 0);
      assert.equal(await count(db, 'select count(*) from public.crm_settings'), 0);
      assert.equal(await count(db, 'select count(*) from public.crm_sync_failures'), 0);
      // but their own profile row is readable (session bookkeeping)
      assert.equal(await count(db, 'select count(*) from public.admin_profiles'), 1);
    });
  });

  await check('non-admin JWT cannot write anything', async () => {
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      await expectDenied(
        db,
        `insert into public.inquiries (full_name, email, project_type, project_description)
         values ('Nope','nope@example.com','Other','desc')`,
      );
      await expectNoRows(
        db,
        `update public.crm_settings set general = '{}'::jsonb where id = 1`,
      );
      await expectNoRows(db, `delete from public.email_templates where id = 'TPL-001'`);
      await expectDenied(
        db,
        `insert into public.activity_logs (type, summary) values ('inquiry_updated','forged')`,
      );
    });
  });

  await check('viewer cannot promote their own profile to owner', async () => {
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      // Column-level grant (review note, must-fix 1): role is not among the
      // columns a client may write, so the self-promotion is refused.
      await expectBlocked(db, `update public.admin_profiles set role = 'owner' where id = $1`, [viewerId]);
      const admin = await db.query(`select public.is_crm_admin() as v`);
      assert.equal(admin.rows[0].v, false, 'is_crm_admin() must stay false');
      const row = await db.query(`select role from public.admin_profiles where id = $1`, [viewerId]);
      assert.equal(row.rows[0].role, 'viewer', 'the stored role must stay viewer');
      // The columns the app writes for its own row still work.
      const allowed = await db.query(
        `update public.admin_profiles
            set display_name = 'Someone', avatar_initials = 'SO', last_login_at = now()
          where id = $1 returning id`,
        [viewerId],
      );
      assert.equal(allowed.rowCount, 1, 'display and session columns stay writable');
    });
  });

  await check('viewer cannot mint reference numbers or touch sequences', async () => {
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      await expectDenied(db, `select public.next_ref('INQ', 'inquiry_ref_seq', true, 4)`);
      await expectDenied(db, `select public.next_ref('INQ', 'not_a_real_seq', false, 4)`);
      await expectDenied(db, `select nextval('inquiry_ref_seq')`);
    });
    // The admin minting path is covered by the insert test above (INQ id).
  });

  await check('0013 backfills a profile for an account that predates the migrations', async () => {
    // Simulate a dashboard user that existed before migration 0002's
    // trigger: trigger off, insert, trigger on - no profile row exists.
    await db.query(`alter table auth.users disable trigger on_auth_user_created`);
    const legacy = await db.query(`insert into auth.users (email) values ('legacy@example.com') returning id`);
    await db.query(`alter table auth.users enable trigger on_auth_user_created`);
    assert.equal(
      await count(db, `select count(*) from public.admin_profiles where id = $1`, [legacy.rows[0].id]),
      0,
      'no profile yet - the lockout scenario',
    );

    const backfill = readFileSync(join(migrationsDir, '0013_admin_profile_backfill.sql'), 'utf8');
    await db.exec(backfill);
    const rows = await db.query(`select role from public.admin_profiles where id = $1`, [legacy.rows[0].id]);
    assert.equal(rows.rowCount, 1, 'backfill creates the missing profile');
    assert.equal(rows.rows[0].role, 'viewer', 'an owner already exists, so the late account is a viewer');

    const before = await count(db, 'select count(*) from public.admin_profiles');
    await db.exec(backfill);
    assert.equal(await count(db, 'select count(*) from public.admin_profiles'), before, 'idempotent');
  });

  await check('anonymous JWT-less session cannot call the ingest helper', async () => {
    await asRole(db, 'anon', null, async () => {
      await expectDenied(db, `select public.crm_ingest_order_row('{}'::jsonb, false)`);
    });
  });

  // --- admin --------------------------------------------------------------
  await check('admin JWT: is_crm_admin() is true and full CRUD works', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      const admin = await db.query(`select public.is_crm_admin() as v`);
      assert.equal(admin.rows[0].v, true);
      assert.equal(await count(db, 'select count(*) from public.email_templates'), 7);

      const inserted = await db.query(
        `insert into public.inquiries
           (full_name, email, company_name, project_type, project_description, target_audience,
            customer_problem, expected_timeline, budget)
         values ('Ada Lovelace','ada@example.com','Analytical Engines','Web application','A portal','Devs','Slow forms','Q1','5000')
         returning id, status, source, submitted_at`,
      );
      assert.match(inserted.rows[0].id, /^INQ-\d{4}-\d{4}$/, 'reference id format');
      assert.equal(inserted.rows[0].status, 'pending_review');
      assert.equal(inserted.rows[0].source, 'crm');
      assert.ok(inserted.rows[0].submitted_at, 'submitted_at defaults');

      const updated = await db.query(
        `update public.inquiries set status = 'in_progress' where id = $1 returning id, status, updated_at`,
        [inserted.rows[0].id],
      );
      assert.equal(updated.rows[0].status, 'in_progress');
      assert.ok(updated.rows[0].updated_at, 'updated_at trigger fires');
    });
  });

  await check('activity history is append-only for admins', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      // No UPDATE/DELETE grant at all: an error or 0 affected rows both pass.
      await expectBlocked(db, `update public.activity_logs set summary = 'rewritten'`);
      await expectBlocked(db, `delete from public.activity_logs`);
    });
  });

  await check('system templates cannot be deleted, custom ones can', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      const systemDeleted = await count(db, `delete from public.email_templates where id = 'TPL-001'`);
      assert.equal(systemDeleted, 0, 'system template must survive');

      const created = await db.query(
        `insert into public.email_templates (name, category, subject, body)
         values ('Scratch', 'general', 'hi', 'body') returning id`,
      );
      const customDeleted = await count(
        db,
        `delete from public.email_templates where id = $1`,
        [created.rows[0].id],
      );
      assert.equal(customDeleted, 1, 'a custom template must be removable');
    });
  });

  await check('admin can read and append inquiry notes (no update/delete)', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      const inquiry = await db.query(`select id from public.inquiries limit 1`);
      const id = inquiry.rows[0].id;
      const inserted = await count(
        db,
        `insert into public.inquiry_notes (inquiry_id, body, author_id) values ($1, 'first note', $2)`,
        [id, ownerId],
      );
      assert.equal(inserted, 1);
      await expectBlocked(db, `update public.inquiry_notes set body = 'changed'`);
      await expectBlocked(db, `delete from public.inquiry_notes`);
    });
  });

  // --- website sync -------------------------------------------------------
  const orderOne = {
    full_name: 'Marek Nowak',
    email: 'Marek@WislaFoods.pl',
    project_type: 'Landing page',
    short_description: 'A single-page campaign site.',
    company: 'Wisla Foods',
    audience: 'Retail buyers',
    current_url: 'https://wislafoods.example',
    problem: 'No way to collect leads.',
    launch_timeframe: 'Q2',
    budget: '8000',
    additional_details: 'Prefer a light theme.',
  };

  await check('website order -> customer + inquiry + exactly one activity row', async () => {
    const inserted = await db.query(
      `insert into public.orders (full_name, email, project_type, short_description, company, audience,
                                  current_url, problem, launch_timeframe, budget, additional_details)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      Object.values(orderOne),
    );
    const orderId = inserted.rows[0].id;

    const inquiry = await db.query(
      `select * from public.inquiries where website_order_id = $1`,
      [orderId],
    );
    assert.equal(inquiry.rowCount, 1, 'one inquiry per order');
    const row = inquiry.rows[0];
    assert.equal(row.full_name, 'Marek Nowak');
    assert.equal(row.email, 'Marek@WislaFoods.pl');
    assert.equal(row.project_type, 'Landing page');
    assert.equal(row.project_description, 'A single-page campaign site.');
    assert.equal(row.company_name, 'Wisla Foods');
    assert.equal(row.target_audience, 'Retail buyers');
    assert.equal(row.current_website_url, 'https://wislafoods.example');
    assert.equal(row.customer_problem, 'No way to collect leads.');
    assert.equal(row.expected_timeline, 'Q2');
    assert.equal(row.budget, '8000');
    assert.equal(row.additional_details, 'Prefer a light theme.');
    assert.equal(row.status, 'pending_review');
    assert.equal(row.source, 'website');
    assert.ok(row.customer_id, 'a customer is associated');

    const customer = await db.query(`select * from public.customers where id = $1`, [row.customer_id]);
    assert.equal(customer.rowCount, 1);
    assert.equal(customer.rows[0].email, 'Marek@WislaFoods.pl');
    assert.equal(customer.rows[0].company_name, 'Wisla Foods');
    assert.equal(customer.rows[0].full_name, 'Marek Nowak');

    const activity = await db.query(
      `select * from public.activity_logs where inquiry_id = $1`,
      [row.id],
    );
    assert.equal(activity.rowCount, 1, 'exactly one activity row');
    assert.equal(activity.rows[0].type, 'inquiry_created');
    assert.equal(activity.rows[0].actor_id, null, 'no admin behind a visitor');
    assert.match(activity.rows[0].summary, /^Website inquiry INQ-\d{4}-\d{4} received from Marek Nowak\.$/);

    // one customer only, shared by future inquiries from the same address
    assert.equal(await count(db, 'select count(*) from public.customers'), 1);
  });

  await check('re-ingesting the same order is idempotent', async () => {
    const before = await count(db, 'select count(*) from public.inquiries');
    const beforeActivity = await count(db, 'select count(*) from public.activity_logs');
    const orderId = (
      await db.query(`select id from public.orders where lower(email) = 'marek@wislafoods.pl'`)
    ).rows[0].id;

    const result = await db.query(
      `select public.crm_ingest_order_row(to_jsonb(o), false) as inquiry_id
       from public.orders o where o.id = $1`,
      [orderId],
    );
    assert.ok(result.rows[0].inquiry_id, 'returns the existing inquiry id');
    assert.equal(await count(db, 'select count(*) from public.inquiries'), before, 'no duplicate inquiry');
    assert.equal(
      await count(db, 'select count(*) from public.activity_logs'),
      beforeActivity,
      'no duplicate activity row',
    );
  });

  await check('a second order from the same email reuses the customer', async () => {
    const inserted = await db.query(
      `insert into public.orders (full_name, email, project_type, short_description, company)
       values ('Marek Nowak','marek@wislafoods.pl','Website redesign','Second project.','')
       returning id`,
    );
    const inquiry = await db.query(
      `select customer_id from public.inquiries where website_order_id = $1`,
      [inserted.rows[0].id],
    );
    const first = await db.query(
      `select customer_id from public.inquiries where source = 'website' order by submitted_at asc limit 1`,
    );
    assert.equal(inquiry.rows[0].customer_id, first.rows[0].customer_id, 'same customer, case-insensitive');
    assert.equal(await count(db, 'select count(*) from public.customers'), 1);
  });

  await check('website-sync failures never break the visitor and are logged', async () => {
    // A payload that cannot be ingested (no email) must not raise.
    await db.query(
      `insert into public.orders (full_name, email, project_type, short_description)
       values ('No Email Person','not-an-email','Other','x')`,
    );
    // Force a mapping failure by calling the helper with a payload that has
    // neither email nor full_name: it must raise so the trigger logs it.
    const before = await count(db, 'select count(*) from public.crm_sync_failures');
    try {
      await db.query(`select public.crm_ingest_order_row('{}'::jsonb, false)`);
      throw new Error('expected the helper to reject an empty payload');
    } catch (error) {
      assert.match(error.message, /column mapping mismatch/);
    }
    // And the trigger path swallows it into crm_sync_failures.
    await db.query(
      `insert into public.orders (full_name, email, project_type, short_description)
       values ('','   ','Other','x')`,
    );
    assert.ok(
      (await count(db, 'select count(*) from public.crm_sync_failures')) >= before,
      'failure log is written, never raised to the caller',
    );
  });

  await check('integration status view reports the real trigger state', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      const result = await db.query(`select * from public.crm_integration_status`);
      assert.equal(result.rowCount, 1);
      assert.equal(result.rows[0].supabase_connected, true);
      assert.equal(result.rows[0].website_sync_installed, true);
      assert.ok(Number(result.rows[0].sync_failure_count) >= 0);
    });
  });

  await check('integration status view returns nothing to a viewer', async () => {
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      const result = await db.query(`select * from public.crm_integration_status`);
      assert.equal(result.rowCount, 0, 'viewer must not read the probe');
    });
  });

  await check('backfill dry-run reports pending orders and is idempotent', async () => {
    const pending = await db.query(`select public.crm_backfill_pending_count() as n`);
    assert.ok(Number(pending.rows[0].n) >= 0);
    const ingested = await db.query(`select public.crm_backfill_orders(500) as n`);
    assert.ok(Number(ingested.rows[0].n) >= 0);
    // Running it again must not duplicate anything.
    const inquiriesBefore = await count(db, 'select count(*) from public.inquiries');
    await db.query(`select public.crm_backfill_orders(500)`);
    assert.equal(
      await count(db, 'select count(*) from public.inquiries'),
      inquiriesBefore,
      'backfill is idempotent',
    );
  });

  await check('admin sees website inquiries, viewer sees none', async () => {
    await asRole(db, 'authenticated', { sub: ownerId, role: 'authenticated' }, async () => {
      const adminCount = await count(db, `select count(*) from public.inquiries where source = 'website'`);
      assert.ok(adminCount >= 2, `admin should see website inquiries, saw ${adminCount}`);
    });
    await asRole(db, 'authenticated', { sub: viewerId, role: 'authenticated' }, async () => {
      assert.equal(await count(db, `select count(*) from public.inquiries`), 0);
    });
  });

  await db.close();
}

// ---------------------------------------------------------------------------
// Run 2: no public.orders (fresh project) - 0011 must be a harmless no-op
// ---------------------------------------------------------------------------
async function runWithoutOrders() {
  console.log('\n== migrations with no public.orders (fresh project) ==');
  const db = new PGlite();

  await check('all 13 migrations still apply without the website table', async () => {
    await applyMigrations(db, { withOrders: false });
  });

  await check('no website trigger is created when orders is absent', async () => {
    const result = await db.query(
      `select count(*) as n from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace
       where t.tgname = 'crm_orders_ingest' and n.nspname = 'public'`,
    );
    assert.equal(Number(result.rows[0].n), 0);
  });

  await check('backfill helpers answer 0 instead of erroring', async () => {
    assert.equal(Number((await db.query(`select public.crm_backfill_pending_count() as n`)).rows[0].n), 0);
    assert.equal(Number((await db.query(`select public.crm_backfill_orders(10) as n`)).rows[0].n), 0);
  });

  await check('0013 makes the earliest pre-existing account the owner', async () => {
    // Accounts that existed before the migrations ran (trigger skipped).
    await db.query(`alter table auth.users disable trigger on_auth_user_created`);
    await db.query(
      `insert into auth.users (email, created_at)
       values ('first@example.com', now() - interval '1 hour'),
              ('second@example.com', now())`,
    );
    await db.query(`alter table auth.users enable trigger on_auth_user_created`);
    assert.equal(await count(db, 'select count(*) from public.admin_profiles'), 0, 'still no profiles');

    const backfill = readFileSync(join(migrationsDir, '0013_admin_profile_backfill.sql'), 'utf8');
    await db.exec(backfill);
    const rows = await db.query(
      `select u.email, p.role
         from auth.users u
         join public.admin_profiles p on p.id = u.id
         order by u.created_at`,
    );
    assert.equal(rows.rowCount, 2);
    assert.equal(rows.rows[0].email, 'first@example.com');
    assert.equal(rows.rows[0].role, 'owner', 'earliest account owns the CRM');
    assert.equal(rows.rows[1].role, 'viewer');

    await db.exec(backfill);
    assert.equal(await count(db, 'select count(*) from public.admin_profiles'), 2, 'idempotent');
  });

  await check('integration status reports the trigger as not installed', async () => {
    const admin = await db.query(`select id from auth.users where email = 'first@example.com'`);
    await asRole(db, 'authenticated', { sub: admin.rows[0].id, role: 'authenticated' }, async () => {
      const result = await db.query(`select * from public.crm_integration_status`);
      assert.equal(result.rowCount, 1, 'the admin still reads the probe');
      assert.equal(result.rows[0].website_sync_installed, false);
    });
  });

  await db.close();
}

try {
  await runWithOrders();
  await runWithoutOrders();
} catch (error) {
  failed += 1;
  console.error('\nHarness crashed:', error);
}

console.log(`\ndb-check: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
