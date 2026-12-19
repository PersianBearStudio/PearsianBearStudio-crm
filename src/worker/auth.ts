/**
 * Cookie handling and Supabase Auth calls for the CRM Worker
 * (INTEGRATION_ARCHITECTURE.md §4).
 *
 * Cookies (review note 4):
 *   __Host-crm_at  access token  Secure; HttpOnly; SameSite=Strict; Path=/
 *   crm_rt         refresh token Secure; HttpOnly; SameSite=Strict; Path=/api
 * The refresh cookie is persistent (Max-Age 7 days) only when the admin
 * ticked "Keep me signed in"; otherwise it is a browser-session cookie.
 *
 * `Secure` works on http://localhost: browsers treat localhost as a secure
 * context and accept Secure cookies there (wrangler dev), while production
 * is always https.
 */

import type { WorkerConfig } from './env.ts';
import { apiError, logServer, type ApiErrorCode } from './http.ts';

export const ACCESS_COOKIE = '__Host-crm_at';
export const REFRESH_COOKIE = 'crm_rt';
export const REFRESH_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export interface CookieSpec {
  name: string;
  value: string;
  path: string;
  /** Seconds; undefined = browser-session cookie (no Max-Age). */
  maxAge?: number;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AuthUser {
  id: string;
  email: string;
  aud?: string;
}

export interface AuthResult {
  ok: boolean;
  tokens?: AuthTokens;
  user?: AuthUser;
  /** True when Supabase answered 429 (map to our rate-limit message). */
  rateLimited?: boolean;
  /** True when the request never reached Supabase (network/transport). */
  networkError?: boolean;
}

/** Serializes one cookie with the fixed security flags. */
export function serializeCookie(spec: CookieSpec): string {
  const parts = [`${spec.name}=${encodeURIComponent(spec.value)}`, `Path=${spec.path}`];
  if (spec.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(spec.maxAge))}`);
  parts.push('HttpOnly', 'Secure', 'SameSite=Strict');
  return parts.join('; ');
}

/** Parses a Cookie request header into a plain map. */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    if (name === '') continue;
    try {
      out[name] = decodeURIComponent(pair.slice(index + 1).trim());
    } catch {
      out[name] = pair.slice(index + 1).trim();
    }
  }
  return out;
}

/** Cookie deletion header (Max-Age=0 with the same flags). */
export function clearCookie(name: string, path: string): string {
  return serializeCookie({ name, value: '', path, maxAge: 0 });
}

export function buildSessionCookies(tokens: AuthTokens, remember: boolean): string[] {
  const cookies = [
    serializeCookie({ name: ACCESS_COOKIE, value: tokens.accessToken, path: '/', maxAge: tokens.expiresIn }),
    serializeCookie({
      name: REFRESH_COOKIE,
      value: encodeRefreshCookie(tokens.refreshToken, remember),
      path: '/api',
      ...(remember ? { maxAge: REFRESH_MAX_AGE } : {}),
    }),
  ];
  return cookies;
}

/**
 * The refresh cookie carries a one-bit "remember me" prefix
 * (`1.<token>` / `0.<token>`) so a rotation can re-issue the cookie with
 * the SAME persistence the admin chose at sign-in. Browsers do not send
 * cookie attributes back, so this bit is the only way to honour
 * "Max-Age only when remember" after a transparent refresh (review note 4).
 * The prefix is stripped before the token ever reaches Supabase.
 */
export function encodeRefreshCookie(token: string, remember: boolean): string {
  return `${remember ? '1' : '0'}.${token}`;
}

export function decodeRefreshCookie(raw: string): { token: string; remember: boolean } {
  const match = /^([01])\.(.*)$/.exec(raw);
  if (match && match[2]) return { token: match[2], remember: match[1] === '1' };
  return { token: raw, remember: false };
}

export function buildLogoutCookies(): string[] {
  return [clearCookie(ACCESS_COOKIE, '/'), clearCookie(REFRESH_COOKIE, '/api')];
}

function authHeaders(config: WorkerConfig): Record<string, string> {
  return {
    apikey: config.publishableKey,
    'Content-Type': 'application/json',
  };
}

/**
 * POST {SUPABASE_URL}/auth/v1/token?grant_type=password
 * Never logs the password; a non-2xx answer is mapped to a generic result.
 */
export async function requestPasswordGrant(
  config: WorkerConfig,
  email: string,
  password: string,
  deps: { fetchImpl: typeof fetch },
): Promise<AuthResult> {
  let response: Response;
  try {
    response = await deps.fetchImpl(`${config.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: authHeaders(config),
      body: JSON.stringify({ email, password }),
    });
  } catch (error) {
    logServer(
      'login fetch failed',
      error instanceof Error ? `${error.name}: ${error.message}` : 'unknown',
    );
    return { ok: false, networkError: true };
  }

  if (response.status === 429) return { ok: false, rateLimited: true };
  if (!response.ok) return { ok: false }; // generic: never reveals which field failed

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
  return tokensFromGrant(payload);
}

/** POST {SUPABASE_URL}/auth/v1/token?grant_type=refresh_token (rotating). */
export async function requestRefreshGrant(
  config: WorkerConfig,
  refreshToken: string,
  deps: { fetchImpl: typeof fetch },
): Promise<AuthResult> {
  let response: Response;
  try {
    response = await deps.fetchImpl(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: authHeaders(config),
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  } catch (error) {
    logServer('refresh fetch failed', error instanceof Error ? error.name : 'unknown');
    return { ok: false };
  }
  if (response.status === 429) return { ok: false, rateLimited: true };
  if (!response.ok) return { ok: false };

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
  return tokensFromGrant(payload);
}

function tokensFromGrant(payload: Record<string, unknown>): AuthResult {
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  const refreshToken = typeof payload.refresh_token === 'string' ? payload.refresh_token : '';
  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 3600;
  const user = payload.user as Record<string, unknown> | undefined;
  const userId = user && typeof user.id === 'string' ? user.id : '';
  const userEmail = user && typeof user.email === 'string' ? user.email : '';
  if (accessToken === '' || refreshToken === '' || userId === '') return { ok: false };
  return {
    ok: true,
    tokens: { accessToken, refreshToken, expiresIn },
    user: { id: userId, email: userEmail },
  };
}

/**
 * GET {SUPABASE_URL}/auth/v1/user with the access token - the
 * authoritative signature/expiry check. Returns the user or null.
 */
export async function verifyAccessToken(
  config: WorkerConfig,
  accessToken: string,
  deps: { fetchImpl: typeof fetch },
): Promise<AuthUser | null> {
  let response: Response;
  try {
    response = await deps.fetchImpl(`${config.supabaseUrl}/auth/v1/user`, {
      headers: { ...authHeaders(config), Authorization: `Bearer ${accessToken}` },
    });
  } catch (error) {
    logServer('session verify fetch failed', error instanceof Error ? error.name : 'unknown');
    return null;
  }
  if (!response.ok) return null;
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    const id = typeof payload.id === 'string' ? payload.id : '';
    const email = typeof payload.email === 'string' ? payload.email : '';
    if (id === '') return null;
    return { id, email };
  } catch {
    return null;
  }
}

/** POST {SUPABASE_URL}/auth/v1/logout - revokes the session server-side. */
export async function revokeSession(
  config: WorkerConfig,
  accessToken: string,
  deps: { fetchImpl: typeof fetch },
): Promise<void> {
  try {
    await deps.fetchImpl(`${config.supabaseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: { ...authHeaders(config), Authorization: `Bearer ${accessToken}` },
    });
  } catch (error) {
    // Best effort: cookies are cleared either way.
    logServer('logout revoke failed', error instanceof Error ? error.name : 'unknown');
  }
}

/** Case-insensitive allowlist decision (ADMIN_EMAIL). */
export function isAllowedAdmin(config: WorkerConfig, email: string): boolean {
  return email.trim().toLowerCase() === config.adminEmail.trim().toLowerCase();
}

/** Decide the auth outcome for a login attempt (review note 5). */
export function loginErrorCode(
  config: WorkerConfig,
  result: AuthResult,
): ApiErrorCode | null {
  if (result.ok && result.user && !isAllowedAdmin(config, result.user.email)) {
    return 'invalid_credentials'; // same generic answer as a wrong password
  }
  if (result.rateLimited) return 'rate_limited';
  if (!result.ok) return 'invalid_credentials';
  return null;
}

/**
 * Resolves the current session from the cookies: verify the access token,
 * transparently refresh (and rotate) when it is missing/expired, then
 * require the allowlist email. Returns null when no valid session exists.
 */
export interface ResolvedSession {
  user: AuthUser;
  /** The (possibly refreshed) access token, for PostgREST calls. */
  accessToken: string;
  /** Set when tokens rotated; the caller must attach these Set-Cookie headers. */
  rotatedCookies?: string[];
  remember: boolean;
}

export async function resolveSession(
  config: WorkerEnvLike,
  cookies: Record<string, string>,
  deps: { fetchImpl: typeof fetch },
): Promise<ResolvedSession | null> {
  const rawRefresh = cookies[REFRESH_COOKIE];
  const { token: refresh, remember } = decodeRefreshCookie(rawRefresh ?? '');
  const access = cookies[ACCESS_COOKIE];
  if (access !== undefined && access !== '') {
    const user = await verifyAccessToken(config, access, deps);
    if (user && isAllowedAdmin(config, user.email)) {
      return { user, accessToken: access, remember };
    }
  }

  if (refresh === '') return null;

  const refreshed = await requestRefreshGrant(config, refresh, deps);
  if (!refreshed.ok || !refreshed.tokens || !refreshed.user) return null;
  if (!isAllowedAdmin(config, refreshed.user.email)) {
    // Non-admin session: revoke it server-side and drop the cookies.
    await revokeSession(config, refreshed.tokens.accessToken, deps);
    return null;
  }
  return {
    user: refreshed.user,
    accessToken: refreshed.tokens.accessToken,
    rotatedCookies: buildSessionCookies(refreshed.tokens, remember),
    remember,
  };
}

/** Minimal structural type so env.ts and auth.ts do not import each other. */
interface WorkerEnvLike {
  supabaseUrl: string;
  publishableKey: string;
  adminEmail: string;
}

/** 401 body used when a protected request has no valid session. */
export function sessionExpired(): Response {
  return apiError(401, 'session_expired', 'Your session has expired. Please sign in again.');
}
