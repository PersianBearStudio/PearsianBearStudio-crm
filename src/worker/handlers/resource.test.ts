import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCESS_COOKIE, REFRESH_COOKIE, encodeRefreshCookie } from '../auth.ts';
import { type WorkerConfig, type WorkerEnv } from '../env.ts';
import { SECURITY_HEADERS } from '../http.ts';
import { handleRequest } from '../router.ts';
import { handleCommunications } from './communications.ts';
import { handleCustomers } from './customers.ts';
import { handleInquiries } from './inquiries.ts';
import { handleSettings } from './settings.ts';
import { handleTemplates } from './templates.ts';
import type { ResourceDeps } from './shared.ts';

/**
 * Resource handler tests (INTEGRATION_ARCHITECTURE.md §9.1): a fake
 * Supabase fetch, no network and no credentials. They pin the behaviours
 * the review called out - one activity row per mutation with the JWT user
 * as actor, escaped PostgREST filters, the user's own token on every call,
 * integrations probed rather than stored, and rotated cookies attached to
 * ordinary resource responses.
 */

const CONFIG: WorkerConfig = {
  supabaseUrl: 'https://example.supabase.co',
  publishableKey: 'publishable-key-for-tests',
  adminEmail: 'persianbearstudio@gmail.com',
};

const ADMIN_ID = '11111111-2222-3333-4444-555555555555';
const ORIGIN = 'https://crm.example.com';
const NOW = '2026-05-01T10:00:00.000Z';
const EARLIER = '2026-04-01T10:00:00.000Z';

interface StubCall {
  url: string;
  init: RequestInit;
}

function stubFetch(
  routes: (url: string, init: RequestInit) => Response | null,
): { fetchImpl: typeof fetch; calls: StubCall[] } {
  const calls: StubCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const effective: RequestInit = init ?? {};
    calls.push({ url, init: effective });
    const response = routes(url, effective);
    if (response) return response;
    return new Response('unexpected call', { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Adds the "signed in as the allowlisted admin" answer to any route table. */
function withSession(
  routes: (url: string, init: RequestInit) => Response | null,
): (url: string, init: RequestInit) => Response | null {
  return (url, init) => {
    if (url.includes('/auth/v1/user')) {
      return jsonResponse({ id: ADMIN_ID, email: 'persianbearstudio@gmail.com' });
    }
    return routes(url, init);
  };
}

function apiRequest(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string | null } = {},
): Request {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-CRM-Request': '1',
    Origin: ORIGIN,
  };
  const cookie = init.cookie === undefined ? `${ACCESS_COOKIE}=at-admin` : init.cookie;
  if (cookie !== null) headers.Cookie = cookie;
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

function depsWith(fetchImpl: typeof fetch, extra: Partial<ResourceDeps> = {}): ResourceDeps {
  return { fetchImpl, ...extra };
}

async function bodyOf<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function inquiryRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'INQ-2026-0001',
    customer_id: 'CUS-0001',
    full_name: 'Sara Ahmadi',
    email: 'sara@example.com',
    company_name: 'Northwind',
    project_type: 'Website',
    project_description: 'A new marketing site.',
    target_audience: 'B2B buyers',
    current_website_url: null,
    customer_problem: 'The current site is dated.',
    expected_timeline: 'Q3',
    budget: '5000',
    additional_details: null,
    status: 'pending_review',
    source: 'crm',
    submitted_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

/** First item of an indexed read; the test fails loudly when absent. */
function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('expected at least one item in the fixture');
  return item;
}

function postsTo(calls: readonly StubCall[], fragment: string): StubCall[] {
  return calls.filter(
    (call) => call.init.method === 'POST' && call.url.includes(fragment),
  );
}

// --- session gate -----------------------------------------------------------

test('resource: no session -> 401 session_expired, no upstream call', async () => {
  const { fetchImpl, calls } = stubFetch(() => null);
  const response = await handleInquiries(
    apiRequest('/api/inquiries', { cookie: null }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 401);
  const body = await bodyOf<{ ok: boolean; error: { code: string } }>(response);
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.error.code, 'session_expired');
  assert.strictEqual(calls.length, 0, 'nothing is read without a session');
});

test('resource: API rate limit exhausted -> 429 with Retry-After', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => null));
  const response = await handleInquiries(
    apiRequest('/api/inquiries'),
    CONFIG,
    depsWith(fetchImpl, { apiRateLimit: async () => false }),
  );
  assert.strictEqual(response.status, 429);
  assert.strictEqual(response.headers.get('Retry-After'), '60');
  const body = await bodyOf<{ error: { code: string } }>(response);
  assert.strictEqual(body.error.code, 'rate_limited');
  assert.strictEqual(calls.length, 1, 'only session verification happened');
});

test('resource: responses carry the CSP and Cache-Control: no-store', async () => {
  const { fetchImpl } = stubFetch(withSession(() => jsonResponse([])));
  const response = await handleInquiries(apiRequest('/api/inquiries'), CONFIG, depsWith(fetchImpl));
  assert.strictEqual(response.status, 200);
  assert.strictEqual(
    response.headers.get('Content-Security-Policy'),
    SECURITY_HEADERS['Content-Security-Policy'],
  );
  assert.strictEqual(response.headers.get('Cache-Control'), 'no-store');
});

// --- list: filters, sorting, the caller's own token --------------------------

test('list inquiries: escaped search, workflow status sort, admin JWT', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiries?')) {
        return jsonResponse([
          inquiryRow({ id: 'INQ-A', status: 'resolved', submitted_at: NOW }),
          inquiryRow({ id: 'INQ-B', status: 'pending_review', submitted_at: EARLIER }),
        ]);
      }
      return null;
    }),
  );

  const url = new URL(`${ORIGIN}/api/inquiries`);
  url.searchParams.set('q', "O'Brien & Sons%");
  url.searchParams.set('status', 'all');
  url.searchParams.set('sort', 'status');

  const response = await handleInquiries(
    new Request(url.toString(), { headers: { Cookie: `${ACCESS_COOKIE}=at-admin` } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{ ok: boolean; data: Array<{ id: string; fullName: string }> }>(response);
  assert.strictEqual(body.ok, true);
  assert.strictEqual(first(body.data).id, 'INQ-A', 'desc keeps the previous in-memory behaviour');
  assert.strictEqual(first(body.data.slice(1)).id, 'INQ-B');
  assert.strictEqual(first(body.data).fullName, 'Sara Ahmadi', 'rows are mapped to camelCase');

  const read = calls.find((call) => call.url.includes('/rest/v1/inquiries?'));
  assert.ok(read, 'the list was read');
  const query = read.url.split('/rest/v1/inquiries?')[1] ?? '';
  assert.ok(query.includes('or=(full_name.ilike.*o%27brien%20%26%20sons*'), `query: ${query}`);
  assert.ok(!read.url.includes("'"), 'no raw quote reaches PostgREST');
  assert.ok(!read.url.includes(' Sons'), 'the term is encoded, not pasted');
  const headers = new Headers(read.init.headers ?? {});
  assert.strictEqual(headers.get('Authorization'), 'Bearer at-admin', "the admin's own JWT");
  assert.strictEqual(headers.get('apikey'), CONFIG.publishableKey);
  assert.ok(!headers.get('Authorization')?.includes('service'), 'never a service key');
});

test('list inquiries: upstream failure -> 503 upstream_unavailable, no body leak', async () => {
  const { fetchImpl } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiries?')) {
        return new Response('{"message":"permission denied for table inquiries"}', { status: 500 });
      }
      return null;
    }),
  );
  const response = await handleInquiries(apiRequest('/api/inquiries'), CONFIG, depsWith(fetchImpl));
  assert.strictEqual(response.status, 503);
  const text = await response.text();
  assert.ok(!text.includes('inquiries'), 'the upstream body is never forwarded');
  const body = JSON.parse(text) as { error: { code: string } };
  assert.strictEqual(body.error.code, 'upstream_unavailable');
});

test('list inquiries: unknown status filter -> 400 validation_failed', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => null));
  const url = new URL(`${ORIGIN}/api/inquiries`);
  url.searchParams.set('status', 'not-a-status');
  const response = await handleInquiries(
    new Request(url.toString(), { headers: { Cookie: `${ACCESS_COOKIE}=at-admin` } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 400);
  const body = await bodyOf<{ error: { code: string } }>(response);
  assert.strictEqual(body.error.code, 'validation_failed');
  assert.strictEqual(calls.length, 1, 'rejected before any database read');
});

// --- mutations: exactly one activity row (review note 1) --------------------

test('PATCH status -> exactly one status_changed row, actor = JWT user id', async () => {
  // Stateful stub: the PATCH really changes what the next read returns.
  let storedStatus = 'pending_review';
  const { fetchImpl, calls } = stubFetch(
    withSession((url, init) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiries?id=eq.')) {
        if (init.method === 'PATCH') {
          storedStatus = 'resolved';
          return jsonResponse([inquiryRow({ status: storedStatus })]);
        }
        return jsonResponse([inquiryRow({ status: storedStatus })]);
      }
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );

  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-2026-0001', { method: 'PATCH', body: { status: 'resolved' } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{ data: { status: string } }>(response);
  assert.strictEqual(body.data.status, 'resolved');

  const activity = postsTo(calls, '/rest/v1/activity_logs');
  assert.strictEqual(activity.length, 1, 'exactly one activity row per mutation');
  const row = JSON.parse(String(first(activity).init.body)) as Record<string, unknown>;
  assert.strictEqual(row.type, 'status_changed');
  assert.strictEqual(row.actor_id, ADMIN_ID);
  assert.strictEqual(row.inquiry_id, 'INQ-2026-0001');
  assert.ok(String(row.summary).includes('pending_review'), 'old status in the summary');
  assert.ok(String(row.summary).includes('resolved'), 'new status in the summary');

  assert.strictEqual(postsTo(calls, '/rest/v1/inquiry_notes').length, 0, 'no note row for a status change');
});

test('PATCH a note only -> one inquiry_notes insert + one note_added row', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url, init) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiry_notes')) return new Response(null, { status: 201 });
      if (url.includes('/rest/v1/inquiries?id=eq.')) {
        if (init.method === 'PATCH') return jsonResponse([inquiryRow()]);
        return jsonResponse([inquiryRow()]);
      }
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );

  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-2026-0001', {
      method: 'PATCH',
      body: { internalNotes: 'Call them back on Friday.' },
    }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);

  const notes = postsTo(calls, '/rest/v1/inquiry_notes');
  assert.strictEqual(notes.length, 1, 'notes are append-only rows');
  const note = JSON.parse(String(first(notes).init.body)) as Record<string, unknown>;
  assert.strictEqual(note.inquiry_id, 'INQ-2026-0001');
  assert.strictEqual(note.body, 'Call them back on Friday.');
  assert.strictEqual(note.author_id, ADMIN_ID, 'note author = Supabase user id');

  const activity = postsTo(calls, '/rest/v1/activity_logs');
  assert.strictEqual(activity.length, 1, 'one row, never note_added AND inquiry_updated');
  const row = JSON.parse(String(first(activity).init.body)) as Record<string, unknown>;
  assert.strictEqual(row.type, 'note_added');
});

test('PATCH status + note together -> still one row (status_changed only)', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url, init) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiry_notes')) return new Response(null, { status: 201 });
      if (url.includes('/rest/v1/inquiries?id=eq.')) {
        if (init.method === 'PATCH') return jsonResponse([inquiryRow({ status: 'resolved' })]);
        return jsonResponse([inquiryRow()]);
      }
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );

  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-2026-0001', {
      method: 'PATCH',
      body: { status: 'resolved', internalNotes: 'Agreed scope.' },
    }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const activity = postsTo(calls, '/rest/v1/activity_logs');
  assert.strictEqual(activity.length, 1);
  const row = JSON.parse(String(first(activity).init.body)) as Record<string, unknown>;
  assert.strictEqual(row.type, 'status_changed', 'most significant change wins');
});

test('PATCH that changes nothing -> 200 without any write', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiries?id=eq.')) return jsonResponse([inquiryRow()]);
      return null;
    }),
  );
  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-2026-0001', { method: 'PATCH', body: { status: 'pending_review' } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const writes = calls.filter(
    (call) =>
      (call.init.method === 'PATCH' || call.init.method === 'POST') &&
      !call.url.includes('/auth/v1/user'),
  );
  assert.strictEqual(writes.length, 0, 'no PATCH, no activity row');
});

test('PATCH an unknown inquiry -> 404 not_found', async () => {
  const { fetchImpl } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiries?id=eq.')) return jsonResponse([]);
      return null;
    }),
  );
  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-NOPE', { method: 'PATCH', body: { status: 'resolved' } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 404);
  const body = await bodyOf<{ error: { code: string } }>(response);
  assert.strictEqual(body.error.code, 'not_found');
});

// --- create -----------------------------------------------------------------

test('POST inquiry: validation failure -> 400 with field messages, no write', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => null));
  const response = await handleInquiries(
    apiRequest('/api/inquiries', { method: 'POST', body: { fullName: '', email: 'nope' } }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 400);
  const body = await bodyOf<{ error: { code: string; fields: Record<string, string> } }>(response);
  assert.strictEqual(body.error.code, 'validation_failed');
  assert.ok(body.error.fields.fullName);
  assert.ok(body.error.fields.email);
  assert.strictEqual(calls.length, 1, 'rejected before touching the database');
});

test('POST inquiry: stored with pending_review + one inquiry_created row', async () => {
  const input = {
    fullName: 'Sara Ahmadi',
    email: 'sara@example.com',
    companyName: null,
    projectType: 'Website',
    projectDescription: 'A new marketing site.',
    targetAudience: 'B2B buyers',
    currentWebsiteUrl: null,
    customerProblem: 'The current site is dated.',
    expectedTimeline: 'Q3',
    budget: '5000',
    additionalDetails: null,
    internalNotes: 'From the contact form.',
  };
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiries')) return jsonResponse([inquiryRow()]);
      if (url.includes('/rest/v1/inquiry_notes')) return new Response(null, { status: 201 });
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );

  const response = await handleInquiries(
    apiRequest('/api/inquiries', { method: 'POST', body: input }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{ data: { id: string; internalNotes: string } }>(response);
  assert.strictEqual(body.data.id, 'INQ-2026-0001');
  assert.strictEqual(body.data.internalNotes, 'From the contact form.');

  const insert = calls.find(
    (call) => call.init.method === 'POST' && call.url.endsWith('/rest/v1/inquiries'),
  );
  assert.ok(insert, 'the inquiry row was inserted');
  const row = JSON.parse(String(insert.init.body)) as Record<string, unknown>;
  assert.strictEqual(row.status, 'pending_review', 'server picks the starting status');
  assert.strictEqual(row.source, 'crm');

  const activity = postsTo(calls, '/rest/v1/activity_logs');
  assert.strictEqual(activity.length, 1);
  const activityRow = JSON.parse(String(first(activity).init.body)) as Record<string, unknown>;
  assert.strictEqual(activityRow.type, 'inquiry_created');
  assert.strictEqual(activityRow.actor_id, ADMIN_ID);
});

test('DELETE inquiry: unknown id -> 404 and nothing is written', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/inquiry_notes?')) return jsonResponse([]);
      if (url.includes('/rest/v1/inquiries?id=eq.')) return jsonResponse([]);
      return null;
    }),
  );
  const response = await handleInquiries(
    apiRequest('/api/inquiries/INQ-NOPE', { method: 'DELETE' }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 404);
  assert.strictEqual(
    calls.filter((call) => call.init.method === 'DELETE').length,
    0,
    'no DELETE without a confirmed record',
  );
});

// --- templates ---------------------------------------------------------------

test('DELETE a system template -> 409 conflict, no DELETE issued', async () => {
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/email_templates?id=eq.')) {
        return jsonResponse([
          {
            id: 'TPL-001',
            name: 'Inquiry Received Confirmation',
            category: 'transactional',
            subject: 'We received your inquiry',
            body: 'Hi {{customer_name}},',
            is_system: true,
            created_at: NOW,
            updated_at: NOW,
          },
        ]);
      }
      return null;
    }),
  );
  const response = await handleTemplates(
    apiRequest('/api/templates/TPL-001', { method: 'DELETE' }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 409);
  const body = await bodyOf<{ error: { code: string } }>(response);
  assert.strictEqual(body.error.code, 'conflict');
  assert.strictEqual(calls.filter((call) => call.init.method === 'DELETE').length, 0);
});

test('POST /api/templates/:id/duplicate -> copy with is_system false + one row', async () => {
  const source = {
    id: 'TPL-001',
    name: 'Project Proposal',
    category: 'sales',
    subject: 'Your proposal',
    body: 'Hi {{customer_name}},',
    is_system: true,
    created_at: NOW,
    updated_at: NOW,
  };
  const { fetchImpl, calls } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/email_templates?id=eq.TPL-001')) return jsonResponse([source]);
      if (url.endsWith('/rest/v1/email_templates')) return jsonResponse([{ ...source, id: 'TPL-008', name: 'Project Proposal (copy)', is_system: false }]);
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );
  const response = await handleTemplates(
    apiRequest('/api/templates/TPL-001/duplicate', { method: 'POST', body: {} }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{ data: { id: string; name: string; isSystem: boolean } }>(response);
  assert.strictEqual(body.data.id, 'TPL-008');
  assert.strictEqual(body.data.isSystem, false);

  const insert = calls.find(
    (call) => call.init.method === 'POST' && call.url.endsWith('/rest/v1/email_templates'),
  );
  assert.ok(insert);
  const row = JSON.parse(String(insert.init.body)) as Record<string, unknown>;
  assert.strictEqual(row.is_system, false, 'a duplicate is never a system template');
  assert.strictEqual(postsTo(calls, '/rest/v1/activity_logs').length, 1);
});

// --- communications ----------------------------------------------------------

test('POST communication asking for "sent" -> 400, nothing recorded', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => null));
  const response = await handleCommunications(
    apiRequest('/api/communications', {
      method: 'POST',
      body: {
        inquiryId: 'INQ-2026-0001',
        channel: 'email',
        direction: 'outbound',
        recipientEmail: 'sara@example.com',
        subject: 'Hello',
        body: 'Hi Sara,',
        status: 'sent',
      },
    }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 400);
  const body = await bodyOf<{ error: { code: string; fields: Record<string, string> } }>(response);
  assert.strictEqual(body.error.code, 'validation_failed');
  assert.ok(body.error.fields.status, 'the refusal is reported on the status field');
  assert.strictEqual(calls.length, 1, 'no row was written for a delivery that never happened');
});

// --- settings: probed, never stored (review note 3) --------------------------

test('GET settings: integrations come from the live probe', async () => {
  const { fetchImpl } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/crm_settings?')) {
        return jsonResponse([
          {
            general: {
              studioName: 'PersianBearStudio',
              contactEmail: 'studio@persianbearstudio.com',
              timezone: 'Europe/Warsaw',
              dateFormat: 'D MMM YYYY',
            },
            appearance: { theme: 'dark', density: 'comfortable' },
            notifications: { emailOnNewInquiry: true, dailyDigest: true, telegramAlerts: false },
          },
        ]);
      }
      if (url.includes('/rest/v1/crm_integration_status')) {
        return jsonResponse([{ website_sync_installed: true, sync_failure_count: 2 }]);
      }
      return null;
    }),
  );
  const response = await handleSettings(apiRequest('/api/settings'), CONFIG, depsWith(fetchImpl));
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{
    data: {
      general: { studioName: string };
      integrations: Record<string, { status: string; note: string }>;
    };
  }>(response);
  assert.strictEqual(body.data.general.studioName, 'PersianBearStudio');
  assert.strictEqual(body.data.integrations.supabase?.status, 'connected');
  assert.strictEqual(body.data.integrations.websiteApi?.status, 'connected');
  assert.ok(body.data.integrations.websiteApi?.note.includes('2 sync failure'));
  assert.strictEqual(body.data.integrations.gmail?.status, 'not_connected');
  assert.strictEqual(body.data.integrations.telegram?.status, 'not_connected');
});

test('GET settings: probe unavailable -> reported as unverified, not guessed', async () => {
  const { fetchImpl } = stubFetch(
    withSession((url) => {
      if (url.includes('/rest/v1/crm_settings?')) return jsonResponse([]);
      if (url.includes('/rest/v1/crm_integration_status')) {
        return new Response('{"message":"permission denied"}', { status: 404 });
      }
      return null;
    }),
  );
  const response = await handleSettings(apiRequest('/api/settings'), CONFIG, depsWith(fetchImpl));
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{
    data: { integrations: Record<string, { status: string; note: string }> };
  }>(response);
  assert.strictEqual(body.data.integrations.websiteApi?.status, 'not_connected');
  assert.ok(
    body.data.integrations.websiteApi?.note.includes('could not be verified'),
    'an unreadable probe is never reported as a working integration',
  );
});

test('PUT settings: client-sent integrations are discarded and recomputed', async () => {
  const storedRow = {
    general: {
      studioName: 'Northwind Studio',
      contactEmail: 'hello@example.com',
      timezone: 'UTC',
      dateFormat: 'YYYY-MM-DD',
    },
    appearance: { theme: 'light', density: 'compact' },
    notifications: { emailOnNewInquiry: false, dailyDigest: false, telegramAlerts: false },
    integrations: {},
  };
  const { fetchImpl, calls } = stubFetch(
    withSession((url, init) => {
      if (init.method === 'POST' && url.endsWith('/rest/v1/crm_settings')) {
        return jsonResponse([storedRow]);
      }
      if (url.includes('/rest/v1/crm_settings?')) return jsonResponse([storedRow]);
      if (url.includes('/rest/v1/crm_integration_status')) {
        return jsonResponse([{ website_sync_installed: false, sync_failure_count: 0 }]);
      }
      if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
      return null;
    }),
  );

  const response = await handleSettings(
    apiRequest('/api/settings', {
      method: 'PUT',
      body: {
        general: storedRow.general,
        appearance: storedRow.appearance,
        notifications: storedRow.notifications,
        integrations: { supabase: { status: 'not_connected', note: 'client claim' } },
      },
    }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 200);

  const insert = postsTo(calls, '/rest/v1/crm_settings');
  assert.strictEqual(insert.length, 1, 'one upsert of the single row');
  const written = JSON.parse(String(first(insert).init.body)) as Record<string, unknown>;
  assert.deepStrictEqual(written.integrations, {}, 'the stored integrations column stays empty');
  assert.deepStrictEqual(written.general, storedRow.general, 'only the three stored groups are kept');

  const body = await bodyOf<{
    data: { general: { studioName: string }; integrations: Record<string, { status: string }> };
  }>(response);
  assert.strictEqual(body.data.general.studioName, 'Northwind Studio');
  assert.strictEqual(
    body.data.integrations.supabase?.status,
    'connected',
    'recomputed from the probe, never the client claim',
  );
  assert.strictEqual(body.data.integrations.websiteApi?.status, 'not_connected');
  assert.strictEqual(postsTo(calls, '/rest/v1/activity_logs').length, 1);
});

test('PUT settings: invalid values -> 400 with field messages', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => null));
  const response = await handleSettings(
    apiRequest('/api/settings', {
      method: 'PUT',
      body: {
        general: { studioName: '', contactEmail: 'not-an-email', timezone: 'UTC', dateFormat: 'nope' },
        appearance: { theme: 'neon', density: 'comfortable' },
        notifications: { emailOnNewInquiry: true, dailyDigest: true, telegramAlerts: false },
      },
    }),
    CONFIG,
    depsWith(fetchImpl),
  );
  assert.strictEqual(response.status, 400);
  const body = await bodyOf<{ error: { code: string; fields: Record<string, string> } }>(response);
  assert.strictEqual(body.error.code, 'validation_failed');
  assert.ok(body.error.fields.studioName);
  assert.ok(body.error.fields.contactEmail);
  assert.ok(body.error.fields.theme);
  assert.ok(body.error.fields.dateFormat);
  assert.strictEqual(
    calls.filter((call) => call.init.method === 'POST').length,
    0,
    'nothing is persisted',
  );
});

// --- transparent refresh on an ordinary resource (review note 4) -------------

test('expired access cookie: resource answer carries the rotated Set-Cookie', async () => {
  const { fetchImpl, calls } = stubFetch((url, init) => {
    if (url.includes('/auth/v1/user')) return new Response('expired', { status: 401 });
    if (url.includes('/auth/v1/token?grant_type=refresh_token')) {
      const payload = {
        access_token: 'at-rotated',
        refresh_token: 'rt-rotated',
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: ADMIN_ID, email: 'persianbearstudio@gmail.com' },
      };
      return jsonResponse(payload);
    }
    if (url.includes('/rest/v1/customers?')) return jsonResponse([]);
    void init;
    return null;
  });

  const request = new Request(`${ORIGIN}/api/customers`, {
    headers: {
      Cookie: `${ACCESS_COOKIE}=stale; ${REFRESH_COOKIE}=${encodeRefreshCookie('rt-old', true)}`,
    },
  });
  const response = await handleCustomers(request, CONFIG, depsWith(fetchImpl));
  assert.strictEqual(response.status, 200);
  const setCookies = response.headers.getSetCookie();
  const access = setCookies.find((cookie) => cookie.startsWith(`${ACCESS_COOKIE}=`));
  const refresh = setCookies.find((cookie) => cookie.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(access?.includes('at-rotated'), 'the new access cookie rides on the resource response');
  assert.ok(refresh?.includes('Max-Age=604800'), 'remember=true keeps 7-day persistence');
  assert.ok(calls.some((call) => call.url.includes('grant_type=refresh_token')));
});

// --- router dispatch ---------------------------------------------------------

function routerEnv(): WorkerEnv {
  return {
    SUPABASE_URL: CONFIG.supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: CONFIG.publishableKey,
    ADMIN_EMAIL: CONFIG.adminEmail,
    ASSETS: {
      fetch: async () => new Response('<!doctype html>', { status: 200 }),
    },
  };
}

test('router: /api/inquiries is dispatched to the resource handler', async () => {
  const { fetchImpl } = stubFetch(withSession(() => jsonResponse([])));
  const response = await handleRequest(
    new Request(`${ORIGIN}/api/inquiries`, { headers: { Cookie: `${ACCESS_COOKIE}=at-admin` } }),
    { env: routerEnv(), fetchImpl },
  );
  assert.strictEqual(response.status, 200);
  const body = await bodyOf<{ ok: boolean; data: unknown[] }>(response);
  assert.strictEqual(body.ok, true);
  assert.deepStrictEqual(body.data, []);
});

test('router: /api/inquiryss is not a resource route', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => jsonResponse([])));
  const response = await handleRequest(
    new Request(`${ORIGIN}/api/inquiryss`, { headers: { Cookie: `${ACCESS_COOKIE}=at-admin` } }),
    { env: routerEnv(), fetchImpl },
  );
  assert.strictEqual(response.status, 404);
  assert.strictEqual(calls.length, 0, 'no session check for an unknown endpoint');
});

test('router: a cross-origin mutation never reaches a resource handler', async () => {
  const { fetchImpl, calls } = stubFetch(withSession(() => jsonResponse([])));
  const response = await handleRequest(
    new Request(`${ORIGIN}/api/inquiries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CRM-Request': '1',
        Origin: 'https://evil.example',
        Cookie: `${ACCESS_COOKIE}=at-admin`,
      },
      body: '{}',
    }),
    { env: routerEnv(), fetchImpl },
  );
  assert.strictEqual(response.status, 403);
  assert.strictEqual(calls.length, 0);
});
