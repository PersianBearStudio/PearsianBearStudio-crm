/**
 * Auth endpoints (INTEGRATION_ARCHITECTURE.md §4).
 *
 * POST /api/auth/login   rate-limited password grant + allowlist, cookies,
 *                        last_login_at upsert and the auth_sign_in row.
 * POST /api/auth/logout  revokes at Supabase, always clears cookies, 204.
 * GET  /api/auth/session verify (transparent refresh) -> {user, expiresAt}.
 * POST /api/auth/refresh explicit refresh with cookie rotation.
 *
 * Review note 5: a wrong password and a non-admin account return the exact
 * same generic 401; a non-admin session is also revoked at Supabase.
 * ADMIN_EMAIL unset fails closed with 503.
 */

import type { WorkerConfig } from '../env.ts';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  buildLogoutCookies,
  buildSessionCookies,
  decodeRefreshCookie,
  isAllowedAdmin,
  parseCookies,
  requestPasswordGrant,
  requestRefreshGrant,
  resolveSession,
  revokeSession,
  sessionExpired,
} from '../auth.ts';
import { SECURITY_HEADERS, apiError, json, logServer, readJsonObject } from '../http.ts';
import { insertActivity, touchLastLogin } from '../supabase.ts';

export interface HandlerDeps {
  fetchImpl: typeof fetch;
  /** Injected rate limiter; returns false when the limit is exceeded. */
  rateLimit?: (key: string) => Promise<boolean>;
  now?: () => number;
}

const GENERIC_CREDENTIALS_MESSAGE = 'Email or password is incorrect.';

function setCookies(response: Response, cookies: string[]): void {
  for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
}

function withSecurityHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!response.headers.has(name)) response.headers.set(name, value);
  }
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store');
  return response;
}

function rateLimitedResponse(retryAfterSeconds: number): Response {
  return apiError(429, 'rate_limited', 'Too many attempts. Please wait a moment before trying again.', undefined, {
    'Retry-After': String(retryAfterSeconds),
  });
}

export async function handleLogin(
  request: Request,
  config: WorkerConfig,
  deps: HandlerDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;

  const email = typeof read.body.email === 'string' ? read.body.email.trim() : '';
  const password = typeof read.body.password === 'string' ? read.body.password : '';
  const remember = read.body.remember === true;

  if (email === '' || password === '') {
    const fields: Record<string, string> = {};
    if (email === '') fields.email = 'Enter your email address.';
    if (password === '') fields.password = 'Enter your password.';
    return apiError(400, 'validation_failed', 'Email and password are required.', fields);
  }

  // Fail closed when the allowlist is not configured (review note 5).
  if (config.adminEmail.trim() === '') {
    return apiError(503, 'server_error', 'Sign-in is not available: the server is missing configuration.');
  }

  // Rate limit: 5 attempts / 60 s per email + client address.
  if (deps.rateLimit) {
    const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const allowed = await deps.rateLimit(`login:${email.toLowerCase()}:${clientIp}`);
    if (!allowed) return rateLimitedResponse(60);
  }

  const result = await requestPasswordGrant(config, email, password, deps);

  // The server never reached Supabase: honest 503, not a fake "wrong password".
  if (result.networkError) {
    return apiError(503, 'upstream_unavailable', 'Cannot reach the sign-in service. Please try again shortly.');
  }

  // Generic 401 for wrong password AND non-admin (identical answer).
  if (!result.ok || !result.tokens || !result.user || !isAllowedAdmin(config, result.user.email)) {
    if (result.rateLimited) return rateLimitedResponse(60);
    if (result.ok && result.tokens) {
      // Valid credentials but not the allowlisted admin: revoke that session
      // so the rejected login leaves nothing usable behind.
      await revokeSession(config, result.tokens.accessToken, deps);
    }
    return apiError(401, 'invalid_credentials', GENERIC_CREDENTIALS_MESSAGE);
  }

  const tokens = result.tokens;
  const user = result.user;

  // Audit + bookkeeping are best effort; auth itself already succeeded.
  try {
    await touchLastLogin(config, tokens.accessToken, user.id, deps);
  } catch (error) {
    logServer('last_login_at update failed', error instanceof Error ? error.name : 'unknown');
  }
  try {
    await insertActivity(
      config,
      tokens.accessToken,
      { type: 'auth_sign_in', actor_id: user.id, summary: 'Signed in to the CRM.' },
      deps,
    );
  } catch (error) {
    logServer('auth_sign_in activity write failed', error instanceof Error ? error.name : 'unknown');
  }

  const response = json({ user: { id: user.id, email: user.email } }, { status: 200 });
  setCookies(response, buildSessionCookies(tokens, remember));
  return response;
}

export async function handleLogout(
  request: Request,
  config: WorkerConfig,
  deps: HandlerDeps,
): Promise<Response> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const access = cookies[ACCESS_COOKIE];

  if (access !== undefined && access !== '') {
    const resolved = await resolveSession(config, cookies, deps);
    if (resolved) {
      try {
        await insertActivity(
          config,
          resolved.accessToken,
          { type: 'auth_sign_out', actor_id: resolved.user.id, summary: 'Signed out of the CRM.' },
          deps,
        );
      } catch (error) {
        logServer('auth_sign_out activity write failed', error instanceof Error ? error.name : 'unknown');
      }
    }
    await revokeSession(config, access, deps);
  }

  // Always 204 and always clears both cookies (even on upstream trouble).
  const response = withSecurityHeaders(new Response(null, { status: 204 }));
  setCookies(response, buildLogoutCookies());
  return response;
}

export async function handleSession(
  request: Request,
  config: WorkerConfig,
  deps: HandlerDeps,
): Promise<Response> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const resolved = await resolveSession(config, cookies, deps);
  if (!resolved) return sessionExpired();

  const profile = await loadProfile(config, resolved.accessToken, resolved.user, deps);
  const response = json({
    user: profile,
    expiresAt: new Date((deps.now ? deps.now() : Date.now()) + 60 * 60 * 1000).toISOString(),
  });
  if (resolved.rotatedCookies) setCookies(response, resolved.rotatedCookies);
  return response;
}

export async function handleRefresh(
  request: Request,
  config: WorkerConfig,
  deps: HandlerDeps,
): Promise<Response> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const { token: refresh, remember } = decodeRefreshCookie(cookies[REFRESH_COOKIE] ?? '');
  if (refresh === '') {
    const expired = sessionExpired();
    setCookies(expired, buildLogoutCookies());
    return expired;
  }

  const result = await requestRefreshGrant(config, refresh, deps);
  if (!result.ok || !result.tokens || !result.user || !isAllowedAdmin(config, result.user.email)) {
    if (result.ok && result.tokens) await revokeSession(config, result.tokens.accessToken, deps);
    const response = sessionExpired();
    setCookies(response, buildLogoutCookies());
    return response;
  }

  const response = json({
    ok: true,
    expiresAt: new Date((deps.now ? deps.now() : Date.now()) + result.tokens.expiresIn * 1000).toISOString(),
  });
  setCookies(response, buildSessionCookies(result.tokens, remember));
  return response;
}

export interface SessionProfile {
  id: string;
  name: string;
  email: string;
  role: string;
  avatarInitials: string;
  createdAt: string;
  lastLoginAt: string | null;
}

/**
 * Loads the admin profile for /api/auth/session using the admin's own
 * JWT (RLS: an admin may read their own row). The allowlist email stays
 * authoritative; profile fields degrade to defaults when unreadable so a
 * missing row never turns a valid session into a 500.
 */
async function loadProfile(
  config: WorkerConfig,
  accessToken: string,
  user: { id: string; email: string },
  deps: HandlerDeps,
): Promise<SessionProfile> {
  const initialsSource = (user.email.split('@')[0] || 'ad').replace(/[^a-z0-9]/gi, '');
  const fallback: SessionProfile = {
    id: user.id,
    name: initialsSource || 'Administrator',
    email: user.email,
    role: 'owner',
    avatarInitials: (initialsSource.slice(0, 2) || 'AD').toUpperCase(),
    createdAt: new Date(0).toISOString(),
    lastLoginAt: null,
  };

  try {
    const response = await deps.fetchImpl(
      `${config.supabaseUrl}/rest/v1/admin_profiles?id=eq.${encodeURIComponent(user.id)}&limit=1`,
      {
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );
    if (!response.ok) return fallback;
    const rows = (await response.json()) as Array<Record<string, unknown>>;
    const row = rows[0];
    if (!row) return fallback;
    return {
      id: typeof row.id === 'string' ? row.id : fallback.id,
      name: typeof row.display_name === 'string' && row.display_name !== '' ? row.display_name : fallback.name,
      email: typeof row.email === 'string' && row.email !== '' ? row.email : fallback.email,
      role: typeof row.role === 'string' && row.role !== '' ? row.role : fallback.role,
      avatarInitials:
        typeof row.avatar_initials === 'string' && row.avatar_initials !== ''
          ? row.avatar_initials
          : fallback.avatarInitials,
      createdAt: typeof row.created_at === 'string' ? row.created_at : fallback.createdAt,
      lastLoginAt: typeof row.last_login_at === 'string' ? row.last_login_at : null,
    };
  } catch (error) {
    logServer('profile load failed', error instanceof Error ? error.name : 'unknown');
    return fallback;
  }
}
