import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  buildLogoutCookies,
  buildSessionCookies,
  decodeRefreshCookie,
  encodeRefreshCookie,
  isAllowedAdmin,
  parseCookies,
  serializeCookie,
} from './auth.ts';
import { checkMutationGuard, escapePostgrestValue, readJsonObject, SECURITY_HEADERS } from './http.ts';
import { resolveConfig, type WorkerEnv } from './env.ts';
import { safeNextPath, handleRequest, isLoginPath, type RouterDeps } from './router.ts';
import { handleLogin, handleLogout, handleRefresh, handleSession } from './handlers/auth.ts';
import type { WorkerConfig } from './env.ts';

/**
 * Worker auth tests (INTEGRATION §9.1): cookie flags, allowlist decision,
 * request guards, and the four auth endpoints against a stubbed Supabase
 * fetch. No network, no credentials.
 */

const CONFIG: WorkerConfig = {
  supabaseUrl: 'https://example.supabase.co',
  publishableKey: 'publishable-key-for-tests',
  adminEmail: 'PersianBearStudio@Gmail.com', // deliberately mixed case
};

const ADMIN_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '99999999-8888-7777-6666-555555555555';

interface StubCall {
  url: string;
  init: RequestInit;
}

/** Builds a fetch stub from a route table; records every call. */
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

function grantPayload(email: string, id: string): unknown {
  return {
    access_token: `at-${id}`,
    refresh_token: `rt-${id}`,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id, email },
  };
}

function loginRequest(body: unknown, origin = 'https://crm.example.com'): Request {
  return new Request(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CRM-Request': '1',
      Origin: origin,
    },
    body: JSON.stringify(body),
  });
}

// --- Cookies ---------------------------------------------------------------

test('cookie flags: HttpOnly, Secure, SameSite=Strict and correct Path', () => {
  const access = serializeCookie({ name: ACCESS_COOKIE, value: 'tok', path: '/', maxAge: 3600 });
  assert.ok(access.includes('__Host-crm_at=tok'), 'access cookie name');
  assert.ok(access.includes('Path=/'), 'access Path=/');
  assert.ok(access.includes('Max-Age=3600'), 'access Max-Age');
  assert.ok(access.includes('HttpOnly'), 'access HttpOnly');
  assert.ok(access.includes('Secure'), 'access Secure');
  assert.ok(access.includes('SameSite=Strict'), 'access SameSite=Strict');
  assert.ok(!access.includes('Domain='), 'host-only cookie has no Domain');

  const refresh = serializeCookie({ name: REFRESH_COOKIE, value: 'rt', path: '/api' });
  assert.ok(refresh.includes('Path=/api'), 'refresh Path=/api');
  assert.ok(!refresh.includes('Max-Age'), 'session cookie has no Max-Age');
  assert.ok(refresh.includes('HttpOnly') && refresh.includes('Secure') && refresh.includes('SameSite=Strict'));
});

test('Max-Age on the refresh cookie only when remember = true', () => {
  const persistent = buildSessionCookies({ accessToken: 'a', refreshToken: 'b', expiresIn: 3600 }, true);
  const session = buildSessionCookies({ accessToken: 'a', refreshToken: 'b', expiresIn: 3600 }, false);

  const persistentRefresh = persistent.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  const sessionRefresh = session.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(persistentRefresh && persistentRefresh.includes('Max-Age=604800'), 'remember -> 7 days');
  assert.ok(sessionRefresh && !sessionRefresh.includes('Max-Age'), 'no remember -> session cookie');

  // The access cookie always carries Max-Age = expires_in.
  const access = session.find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  assert.ok(access && access.includes('Max-Age=3600'));
});

test('remember flag survives refresh-cookie rotation', () => {
  assert.strictEqual(decodeRefreshCookie(encodeRefreshCookie('rt-value', true)).remember, true);
  assert.strictEqual(decodeRefreshCookie(encodeRefreshCookie('rt-value', false)).remember, false);
  assert.strictEqual(decodeRefreshCookie(encodeRefreshCookie('rt-value', true)).token, 'rt-value');
  // A bare token (no prefix) degrades to a session cookie, never a crash.
  assert.deepStrictEqual(decodeRefreshCookie('bare-token'), { token: 'bare-token', remember: false });
});

test('logout clears both cookies with Max-Age=0', () => {
  const cleared = buildLogoutCookies();
  const access = cleared.find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  const refresh = cleared.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(access && access.includes('Max-Age=0') && access.includes('Path=/'));
  assert.ok(refresh && refresh.includes('Max-Age=0') && refresh.includes('Path=/api'));
});

test('parseCookies decodes values and ignores junk pairs', () => {
  const parsed = parseCookies('__Host-crm_at=a%20b; crm_rt=1.xyz; =broken; malformed');
  assert.strictEqual(parsed[ACCESS_COOKIE], 'a b');
  assert.strictEqual(parsed['crm_rt'], '1.xyz');
  assert.strictEqual(parsed['malformed'], undefined, 'a pair without = carries no value');
  assert.strictEqual(parsed[''], undefined, 'empty names are skipped');
});

// --- Configuration fail-closed --------------------------------------------

test('ADMIN_EMAIL unset fails closed (review note 5)', () => {
  const resolution = resolveConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'k' });
  assert.strictEqual(resolution.ok, false);
});

test('missing Supabase URL/key also fails closed', () => {
  assert.strictEqual(resolveConfig({ ADMIN_EMAIL: 'a@b.co' }).ok, false);
  assert.strictEqual(
    resolveConfig({ ADMIN_EMAIL: 'a@b.co', SUPABASE_URL: 'https://x.supabase.co' }).ok,
    false,
  );
});

test('valid configuration resolves with a trimmed, slash-free URL', () => {
  const resolution = resolveConfig({
    ADMIN_EMAIL: '  a@b.co  ',
    SUPABASE_URL: 'https://x.supabase.co/',
    SUPABASE_PUBLISHABLE_KEY: ' k ',
  });
  assert.strictEqual(resolution.ok, true);
  if (resolution.ok) {
    assert.strictEqual(resolution.config.supabaseUrl, 'https://x.supabase.co');
    assert.strictEqual(resolution.config.adminEmail, 'a@b.co');
    assert.strictEqual(resolution.config.publishableKey, 'k');
  }
});

// --- Allowlist ---------------------------------------------------------------

test('allowlist comparison is case-insensitive and trims', () => {
  assert.strictEqual(isAllowedAdmin(CONFIG, 'persianbearstudio@gmail.com'), true);
  assert.strictEqual(isAllowedAdmin(CONFIG, ' PERSIANBEARSTUDIO@GMAIL.COM '), true);
  assert.strictEqual(isAllowedAdmin(CONFIG, 'someone@gmail.com'), false);
  assert.strictEqual(isAllowedAdmin(CONFIG, ''), false);
});

// --- Request guards ----------------------------------------------------------

test('mutation guard rejects a foreign Origin', () => {
  const request = new Request('https://crm.example.com/api/inquiries', {
    method: 'POST',
    headers: { 'X-CRM-Request': '1', Origin: 'https://evil.example' },
    body: '{}',
  });
  const guarded = checkMutationGuard(request);
  assert.ok(guarded, 'cross-origin must be rejected');
  assert.strictEqual(guarded.status, 403);
});

test('mutation guard rejects a missing X-CRM-Request marker', () => {
  const request = new Request('https://crm.example.com/api/inquiries', {
    method: 'POST',
    headers: { Origin: 'https://crm.example.com' },
    body: '{}',
  });
  const guarded = checkMutationGuard(request);
  assert.ok(guarded, 'missing marker must be rejected');
  assert.strictEqual(guarded.status, 403);
});

test('mutation guard accepts same-origin with the marker', () => {
  const request = new Request('https://crm.example.com/api/inquiries', {
    method: 'POST',
    headers: { 'X-CRM-Request': '1', Origin: 'https://crm.example.com' },
    body: '{}',
  });
  assert.strictEqual(checkMutationGuard(request), null);
});

test('readJsonObject enforces content type, size and shape', async () => {
  const wrongType = await readJsonObject(
    new Request('https://x/api', { method: 'POST', body: 'a=1', headers: { 'Content-Type': 'text/plain' } }),
  );
  assert.strictEqual(wrongType.ok, false);
  if (!wrongType.ok) assert.strictEqual(wrongType.response.status, 400);

  const notJson = await readJsonObject(
    new Request('https://x/api', { method: 'POST', body: '{oops', headers: { 'Content-Type': 'application/json' } }),
  );
  assert.strictEqual(notJson.ok, false);

  const array = await readJsonObject(
    new Request('https://x/api', {
      method: 'POST',
      body: '[1,2]',
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  assert.strictEqual(array.ok, false, 'arrays are not accepted');

  const huge = await readJsonObject(
    new Request('https://x/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(1024 * 1024) },
      body: '{}',
    }),
  );
  assert.strictEqual(huge.ok, false, 'oversized body is rejected');

  const good = await readJsonObject(
    new Request('https://x/api', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@b.co' }),
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  assert.strictEqual(good.ok, true);
  if (good.ok) assert.strictEqual(good.body.email, 'a@b.co');
});

test('PostgREST filter escaping neutralises query injection', () => {
  const escaped = escapePostgrestValue('x&y,zone(or)');
  assert.ok(!escaped.includes('&'));
  assert.ok(!escaped.includes(','));
  assert.ok(!escaped.includes('('));
  assert.ok(!escaped.includes(')'));
});

// --- POST /api/auth/login ----------------------------------------------------

test('login: wrong password -> generic 401 invalid_credentials', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse({ error: 'invalid_grant' }, 400));
  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'nope', remember: true }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 401);
  const body = (await response.json()) as { ok: boolean; error: { code: string; message: string } };
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.error.code, 'invalid_credentials');
  assert.strictEqual(body.error.message, 'Email or password is incorrect.');
  assert.strictEqual(calls.length, 1, 'only the password grant is called');
  // The password never appears in the response body.
  const text = JSON.stringify(body);
  assert.ok(!text.includes('nope'));
});

test('login: valid credentials but non-admin -> same generic 401 + session revoked', async () => {
  const { fetchImpl, calls } = stubFetch((url) => {
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('intruder@example.com', OTHER_ID));
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 });
    return null;
  });
  const response = await handleLogin(
    loginRequest({ email: 'intruder@example.com', password: 'whatever', remember: false }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 401);
  const body = (await response.json()) as { error: { code: string; message: string } };
  assert.strictEqual(body.error.code, 'invalid_credentials');
  assert.strictEqual(body.error.message, 'Email or password is incorrect.', 'identical message to a wrong password');
  const revoked = calls.some((call) => call.url.includes('/auth/v1/logout'));
  assert.ok(revoked, 'the non-admin session must be revoked at Supabase');
});

test('login: allowlisted admin gets cookies, last_login_at and auth_sign_in', async () => {
  const { fetchImpl, calls } = stubFetch((url, init) => {
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('persianbearstudio@gmail.com', ADMIN_ID));
    if (url.includes('/rest/v1/admin_profiles')) return new Response(null, { status: 204 });
    if (url.includes('/rest/v1/activity_logs')) {
      const row = JSON.parse(String(init.body)) as { type: string; actor_id: string; summary: string };
      assert.strictEqual(row.type, 'auth_sign_in');
      assert.strictEqual(row.actor_id, ADMIN_ID);
      assert.strictEqual(row.summary, 'Signed in to the CRM.');
      return new Response(null, { status: 201 });
    }
    return null;
  });

  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'correct-horse', remember: true }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 200);
  const body = (await response.json()) as { user: { id: string; email: string } };
  assert.strictEqual(body.user.id, ADMIN_ID);
  assert.strictEqual(body.user.email, 'persianbearstudio@gmail.com');
  assert.ok(!JSON.stringify(body).includes('correct-horse'), 'no password in the response');

  const setCookies = response.headers.getSetCookie();
  assert.strictEqual(setCookies.length, 2, 'access + refresh cookies');
  const access = setCookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`)) ?? '';
  const refresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`)) ?? '';
  assert.ok(access.includes('HttpOnly') && access.includes('Secure') && access.includes('SameSite=Strict'));
  assert.ok(access.includes('Path=/') && access.includes('Max-Age=3600'));
  assert.ok(refresh.includes('Path=/api') && refresh.includes('Max-Age=604800'), 'remember=true persists 7 days');

  assert.ok(calls.some((c) => c.url.includes('/rest/v1/admin_profiles')), 'last_login_at upserted');
  assert.ok(calls.some((c) => c.url.includes('/rest/v1/activity_logs')), 'auth_sign_in written');
});

test('login: remember=false issues a session-only refresh cookie', async () => {
  const { fetchImpl } = stubFetch((url) => {
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('persianbearstudio@gmail.com', ADMIN_ID));
    if (url.includes('/rest/v1/')) return new Response(null, { status: 204 });
    return null;
  });
  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'correct-horse', remember: false }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 200);
  const refresh = response.headers.getSetCookie().find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(refresh && !refresh.includes('Max-Age'), 'no Max-Age without remember');
});

test('login: rate limiter exhaustion -> 429 with Retry-After', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse({}, 500));
  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'x', remember: false }),
    CONFIG,
    { fetchImpl, rateLimit: async () => false },
  );
  assert.strictEqual(response.status, 429);
  assert.strictEqual(response.headers.get('Retry-After'), '60');
  const body = (await response.json()) as { error: { code: string } };
  assert.strictEqual(body.error.code, 'rate_limited');
  assert.strictEqual(calls.length, 0, 'no upstream call once limited');
});

test('login: upstream 429 maps to our rate-limit contract', async () => {
  const { fetchImpl } = stubFetch(() => new Response('slow down', { status: 429 }));
  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'x', remember: false }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 429);
  const body = (await response.json()) as { error: { code: string } };
  assert.strictEqual(body.error.code, 'rate_limited');
});

test('login: upstream network failure -> 503 upstream_unavailable (no upstream body)', async () => {
  const fetchImpl = (async () => {
    throw new Error('ECONNREFUSED secret detail');
  }) as typeof fetch;
  const response = await handleLogin(
    loginRequest({ email: 'persianbearstudio@gmail.com', password: 'x', remember: false }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 503);
  const text = await response.text();
  assert.ok(!text.includes('ECONNREFENT') && !text.includes('secret detail'), 'no upstream detail leaks');
  const body = JSON.parse(text) as { error: { code: string } };
  assert.strictEqual(body.error.code, 'upstream_unavailable');
});

test('login: missing fields -> 400 with per-field messages', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleLogin(loginRequest({ email: '', password: '' }), CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 400);
  const body = (await response.json()) as { error: { code: string; fields: Record<string, string> } };
  assert.strictEqual(body.error.code, 'validation_failed');
  assert.ok(body.error.fields.email);
  assert.ok(body.error.fields.password);
});

test('login: non-JSON body -> 400 validation_failed', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const request = new Request('https://crm.example.com/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Request': '1' },
    body: 'not json at all',
  });
  const response = await handleLogin(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 400);
});

// --- GET /api/auth/session ---------------------------------------------------

test('session: valid access cookie -> profile, no rotation', async () => {
  const { fetchImpl, calls } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) {
      return jsonResponse({ id: ADMIN_ID, email: 'persianbearstudio@gmail.com' });
    }
    if (url.includes('/rest/v1/admin_profiles')) {
      return jsonResponse([
        {
          id: ADMIN_ID,
          email: 'persianbearstudio@gmail.com',
          display_name: 'PersianBear Studio',
          role: 'owner',
          avatar_initials: 'PB',
          created_at: '2026-01-01T00:00:00.000Z',
          last_login_at: '2026-06-01T09:00:00.000Z',
        },
      ]);
    }
    return null;
  });

  const request = new Request('https://crm.example.com/api/auth/session', {
    headers: { Cookie: `${ACCESS_COOKIE}=at-${ADMIN_ID}` },
  });
  const response = await handleSession(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 200);
  const body = (await response.json()) as {
    user: { id: string; name: string; role: string; email: string; lastLoginAt: string | null };
    expiresAt: string;
  };
  assert.strictEqual(body.user.id, ADMIN_ID);
  assert.strictEqual(body.user.name, 'PersianBear Studio');
  assert.strictEqual(body.user.role, 'owner');
  assert.strictEqual(body.user.lastLoginAt, '2026-06-01T09:00:00.000Z');
  assert.ok(body.expiresAt.endsWith('Z'));
  assert.strictEqual(response.headers.getSetCookie().length, 0, 'no rotation on a live access token');
  assert.ok(calls.some((c) => c.url.includes('/auth/v1/user')), 'authoritative verification happened');
});

test('session: no cookies -> 401 session_expired', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleSession(
    new Request('https://crm.example.com/api/auth/session'),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 401);
  const body = (await response.json()) as { error: { code: string } };
  assert.strictEqual(body.error.code, 'session_expired');
});

test('session: expired access + valid refresh -> transparent rotation with Set-Cookie', async () => {
  const { fetchImpl, calls } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) return new Response('expired', { status: 401 });
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('persianbearstudio@gmail.com', ADMIN_ID));
    if (url.includes('/rest/v1/admin_profiles')) return jsonResponse([]);
    return null;
  });

  const request = new Request('https://crm.example.com/api/auth/session', {
    headers: { Cookie: `${ACCESS_COOKIE}=stale; ${REFRESH_COOKIE}=${encodeRefreshCookie('rt-old', true)}` },
  });
  const response = await handleSession(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 200);

  const setCookies = response.headers.getSetCookie();
  assert.ok(setCookies.length >= 1, 'rotation must be returned as Set-Cookie');
  const access = setCookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  const refresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(access?.includes('at-'), 'new access token cookie');
  assert.ok(refresh?.includes('Max-Age=604800'), 'remember=true keeps the 7-day persistence');
  assert.ok(calls.some((c) => c.url.includes('/auth/v1/token?grant_type=refresh_token')));
});

test('session: refresh for a non-admin -> 401 and the session is revoked', async () => {
  const { fetchImpl, calls } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) return new Response('expired', { status: 401 });
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('intruder@example.com', OTHER_ID));
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 });
    return null;
  });
  const request = new Request('https://crm.example.com/api/auth/session', {
    headers: { Cookie: `${REFRESH_COOKIE}=${encodeRefreshCookie('rt-old', false)}` },
  });
  const response = await handleSession(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 401);
  assert.ok(calls.some((c) => c.url.includes('/auth/v1/logout')), 'non-admin refresh revoked');
});

// --- POST /api/auth/refresh --------------------------------------------------

test('refresh: explicit refresh rotates both cookies', async () => {
  const { fetchImpl } = stubFetch((url) => {
    if (url.includes('/auth/v1/token')) return jsonResponse(grantPayload('persianbearstudio@gmail.com', ADMIN_ID));
    return null;
  });
  const request = new Request('https://crm.example.com/api/auth/refresh', {
    method: 'POST',
    headers: { Cookie: `${REFRESH_COOKIE}=${encodeRefreshCookie('rt-old', true)}` },
  });
  const response = await handleRefresh(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 200);
  const setCookies = response.headers.getSetCookie();
  const access = setCookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  const refresh = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  assert.ok(access?.includes('at-'), 'rotated access cookie returned');
  assert.ok(refresh?.includes('Max-Age=604800'), 'persistence preserved across rotation');
});

test('refresh: no refresh cookie -> 401 + cookies cleared', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleRefresh(
    new Request('https://crm.example.com/api/auth/refresh', { method: 'POST' }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 401);
  const cleared = response.headers.getSetCookie().filter((c) => c.includes('Max-Age=0'));
  assert.ok(cleared.length >= 2, 'both cookies cleared');
});

// --- POST /api/auth/logout ---------------------------------------------------

test('logout: revokes at Supabase, clears cookies, always 204', async () => {
  const { fetchImpl, calls } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) return jsonResponse({ id: ADMIN_ID, email: 'persianbearstudio@gmail.com' });
    if (url.includes('/auth/v1/logout')) return new Response(null, { status: 204 });
    if (url.includes('/rest/v1/activity_logs')) return new Response(null, { status: 201 });
    if (url.includes('/rest/v1/admin_profiles')) return jsonResponse([]);
    return null;
  });
  const request = new Request('https://crm.example.com/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: `${ACCESS_COOKIE}=at-${ADMIN_ID}; ${REFRESH_COOKIE}=${encodeRefreshCookie('rt', true)}` },
  });
  const response = await handleLogout(request, CONFIG, { fetchImpl });
  assert.strictEqual(response.status, 204);
  const cleared = response.headers.getSetCookie().filter((c) => c.includes('Max-Age=0'));
  assert.strictEqual(cleared.length, 2, 'both cookies cleared');
  assert.ok(calls.some((c) => c.url.includes('/auth/v1/logout')), 'revoked at Supabase');
  assert.ok(
    calls.some((c) => c.url.includes('/rest/v1/activity_logs')),
    'auth_sign_out activity written by the server',
  );
  // Security headers on the 204 too.
  assert.strictEqual(response.headers.get('Content-Security-Policy'), SECURITY_HEADERS['Content-Security-Policy']);
});

test('logout: no session at all still answers 204 and clears cookies', async () => {
  const { fetchImpl, calls } = stubFetch(() => null);
  const response = await handleLogout(
    new Request('https://crm.example.com/api/auth/logout', { method: 'POST' }),
    CONFIG,
    { fetchImpl },
  );
  assert.strictEqual(response.status, 204);
  assert.strictEqual(calls.length, 0, 'no upstream calls without a cookie');
  assert.strictEqual(response.headers.getSetCookie().filter((c) => c.includes('Max-Age=0')).length, 2);
});

// --- Router: HTML gate + fail-closed ----------------------------------------

function routerEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    SUPABASE_URL: CONFIG.supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: CONFIG.publishableKey,
    ADMIN_EMAIL: CONFIG.adminEmail,
    ASSETS: {
      fetch: async () =>
        new Response('<!doctype html><html><body>app</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
    },
    ...overrides,
  };
}

function routerDeps(env: WorkerEnv, fetchImpl: typeof fetch): RouterDeps {
  return { env, fetchImpl };
}

test('HTML: unauthenticated navigation -> 302 to /login/ with no-store', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleRequest(
    new Request('https://crm.example.com/inquiries?status=all'),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 302);
  const location = response.headers.get('Location') ?? '';
  assert.ok(location.startsWith('/login/'), `got ${location}`);
  assert.ok(location.includes('next='), 'safe redirect param is carried');
  assert.strictEqual(response.headers.get('Cache-Control'), 'no-store');
  assert.ok(response.headers.get('Content-Security-Policy'), 'security headers on redirects');
});

test('HTML: signed-in visit to /login/ -> 302 to /', async () => {
  const { fetchImpl } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) return jsonResponse({ id: ADMIN_ID, email: 'persianbearstudio@gmail.com' });
    return null;
  });
  const response = await handleRequest(
    new Request('https://crm.example.com/login/', {
      headers: { Cookie: `${ACCESS_COOKIE}=at-${ADMIN_ID}` },
    }),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 302);
  assert.strictEqual(response.headers.get('Location'), '/');
});

test('HTML: unauthenticated /login/ is served (no redirect loop)', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleRequest(
    new Request('https://crm.example.com/login/'),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.headers.get('Cache-Control'), 'no-store');
  assert.ok(response.headers.get('Content-Security-Policy'));
});

test('HTML: signed-in app page is served with no-store + CSP', async () => {
  const { fetchImpl } = stubFetch((url) => {
    if (url.includes('/auth/v1/user')) return jsonResponse({ id: ADMIN_ID, email: 'persianbearstudio@gmail.com' });
    return null;
  });
  const response = await handleRequest(
    new Request('https://crm.example.com/customers/', {
      headers: { Cookie: `${ACCESS_COOKIE}=at-${ADMIN_ID}` },
    }),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.headers.get('Cache-Control'), 'no-store');
  assert.strictEqual(
    response.headers.get('Content-Security-Policy'),
    SECURITY_HEADERS['Content-Security-Policy'],
    'Worker CSP must be byte-identical to public/_headers',
  );
});

test('fail-closed: missing ADMIN_EMAIL -> 503 for HTML and API alike', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const env = routerEnv({ ADMIN_EMAIL: undefined });
  const html = await handleRequest(new Request('https://crm.example.com/'), routerDeps(env, fetchImpl));
  assert.strictEqual(html.status, 503);

  const api = await handleRequest(
    new Request('https://crm.example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Request': '1' },
      body: '{}',
    }),
    routerDeps(env, fetchImpl),
  );
  assert.strictEqual(api.status, 503);
});

test('API: unknown endpoint -> 404 not_found in the error contract', async () => {
  const { fetchImpl } = stubFetch(() => null);
  const response = await handleRequest(
    new Request('https://crm.example.com/api/nope'),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 404);
  const body = (await response.json()) as { ok: boolean; error: { code: string } };
  assert.strictEqual(body.ok, false);
  assert.strictEqual(body.error.code, 'not_found');
});

test('API: cross-origin mutation never reaches a handler', async () => {
  const { fetchImpl, calls } = stubFetch(() => null);
  const response = await handleRequest(
    new Request('https://crm.example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Request': '1', Origin: 'https://evil.example' },
      body: '{}',
    }),
    routerDeps(routerEnv(), fetchImpl),
  );
  assert.strictEqual(response.status, 403);
  assert.strictEqual(calls.length, 0, 'no Supabase call for a rejected origin');
});

// --- helpers -----------------------------------------------------------------

test('safeNextPath only allows same-origin app paths', () => {
  assert.strictEqual(safeNextPath('/inquiries?status=all'), '/inquiries?status=all');
  assert.strictEqual(safeNextPath('//evil.example'), null);
  assert.strictEqual(safeNextPath('https://evil.example'), null);
  assert.strictEqual(safeNextPath('/login/'), null);
  assert.strictEqual(safeNextPath(null), null);
  assert.strictEqual(safeNextPath(''), null);
  // Review note (James): browsers treat a backslash as a slash, so the raw
  // value is rejected outright, and control characters never pass either.
  assert.strictEqual(safeNextPath('/\\evil.example'), null);
  assert.strictEqual(safeNextPath('/login?next=1'), null);
  assert.strictEqual(safeNextPath('/inquiries\u0009'), null);
  assert.strictEqual(safeNextPath('/customers/view?id=CUS-0001'), '/customers/view?id=CUS-0001');
});

test('isLoginPath recognises both login spellings', () => {
  assert.strictEqual(isLoginPath('/login'), true);
  assert.strictEqual(isLoginPath('/login/'), true);
  assert.strictEqual(isLoginPath('/logins'), false);
  assert.strictEqual(isLoginPath('/'), false);
});
