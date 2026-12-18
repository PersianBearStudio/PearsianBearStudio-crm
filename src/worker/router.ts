/**
 * Router (INTEGRATION_ARCHITECTURE.md §2, §4).
 *
 * Two responsibilities:
 *   1. /api/*  -> JSON handlers (auth now, resources in Phase 4);
 *   2. HTML    -> server-side session gate: unauthenticated navigations get
 *      a 302 to /login/ before a single byte of the app shell is painted,
 *      and a signed-in visit to /login/ bounces to /.
 *
 * The route list mirrors `run_worker_first` in wrangler.toml; anything the
 * Worker does not handle is served straight from Workers Assets (which
 * keeps applying public/_headers, including the 404 page).
 */

import { resolveConfig, type WorkerConfig, type WorkerEnv } from './env.ts';
import { SECURITY_HEADERS, apiError, checkMutationGuard, isMutatingMethod, plainText, redirect } from './http.ts';
import { ACCESS_COOKIE, REFRESH_COOKIE, parseCookies, resolveSession } from './auth.ts';
import { handleLogin, handleLogout, handleRefresh, handleSession } from './handlers/auth.ts';
import type { ResourceDeps } from './handlers/shared.ts';
import { handleActivity } from './handlers/activity.ts';
import { handleCommunications } from './handlers/communications.ts';
import { handleCustomers } from './handlers/customers.ts';
import { handleInquiries } from './handlers/inquiries.ts';
import { handleSettings } from './handlers/settings.ts';
import { handleTemplates } from './handlers/templates.ts';

export interface RouterDeps extends ResourceDeps {
  env: WorkerEnv;
}

export function isLoginPath(pathname: string): boolean {
  return pathname === '/login' || pathname.startsWith('/login/');
}

/**
 * Everything the Worker serves for HTML is either the login page or a
 * protected app route (mirrors `run_worker_first`), so the gate is simply
 * "not the login page". Unknown paths never reach here: they fall through
 * to Workers Assets + `not_found_handling = "404-page"`.
 */
export function isProtectedHtmlPath(pathname: string): boolean {
  return !isLoginPath(pathname);
}

/**
 * Safe redirect parameter: only same-origin absolute paths that are not
 * protocol-relative (`//evil.com`) and not the login page itself.
 *
 * Review note (James): `/\evil.com` must not pass - browsers treat the
 * backslash as a slash, so a raw backslash or control character is
 * rejected outright, then the candidate is resolved against a fixed
 * sentinel origin and must still be on that origin (which also rejects
 * `//host` and any absolute URL), before the login-page rule applies.
 */
const SAFE_NEXT_ORIGIN = 'http://crm.invalid';

export function safeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  let resolved: URL;
  try {
    resolved = new URL(raw, SAFE_NEXT_ORIGIN);
  } catch {
    return null;
  }
  if (resolved.origin !== SAFE_NEXT_ORIGIN) return null;
  if (isLoginPath(resolved.pathname)) return null;
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export async function handleRequest(request: Request, deps: RouterDeps): Promise<Response> {
  const { env } = deps;
  const resolution = resolveConfig(env);
  if (!resolution.ok) {
    // Fail closed (review note 5): no configuration, no CRM.
    return plainText(503, `PersianBearStudio CRM is not configured: ${resolution.message}`);
  }
  const config: WorkerConfig = resolution.config;
  const url = new URL(request.url);

  if (url.pathname.startsWith('/api/')) {
    return routeApi(request, config, deps, url);
  }

  return gateHtml(request, config, deps, url);
}

async function routeApi(
  request: Request,
  config: WorkerConfig,
  deps: RouterDeps,
  url: URL,
): Promise<Response> {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  // Every mutating /api request carries the same-origin + marker guard.
  if (isMutatingMethod(method)) {
    const guarded = checkMutationGuard(request);
    if (guarded) return guarded;
  }

  if (pathname === '/api/auth/login' && method === 'POST') return handleLogin(request, config, deps);
  if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(request, config, deps);
  if (pathname === '/api/auth/session' && method === 'GET') return handleSession(request, config, deps);
  if (pathname === '/api/auth/refresh' && method === 'POST') return handleRefresh(request, config, deps);

  // Resource handlers: exact collection path or one of its records.
  if (isRoute(pathname, '/api/inquiries')) return handleInquiries(request, config, deps);
  if (isRoute(pathname, '/api/customers')) return handleCustomers(request, config, deps);
  if (isRoute(pathname, '/api/templates')) return handleTemplates(request, config, deps);
  if (isRoute(pathname, '/api/communications')) return handleCommunications(request, config, deps);
  if (isRoute(pathname, '/api/activity')) return handleActivity(request, config, deps);
  if (isRoute(pathname, '/api/settings')) return handleSettings(request, config, deps);

  return apiError(404, 'not_found', 'This endpoint does not exist.');
}

/** True for `/api/x` and `/api/x/...`, never for `/api/xyz`. */
function isRoute(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * HTML gate: resolve the session (transparent refresh included), then
 * either redirect or serve the asset through the Worker with security
 * headers + `Cache-Control: no-store`.
 */
async function gateHtml(
  request: Request,
  config: WorkerConfig,
  deps: RouterDeps,
  url: URL,
): Promise<Response> {
  const { pathname, search } = url;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const hasAnyCookie = cookies[ACCESS_COOKIE] !== undefined || cookies[REFRESH_COOKIE] !== undefined;
  const resolved = hasAnyCookie ? await resolveSession(config, cookies, deps) : null;

  if (isLoginPath(pathname)) {
    if (resolved) {
      const response = redirect('/');
      attachCookies(response, resolved.rotatedCookies);
      return response;
    }
    return serveAsset(request, deps);
  }

  if (!resolved) {
    const next = safeNextPath(`${pathname}${search}`);
    const target = next ? `/login/?next=${encodeURIComponent(next)}` : '/login/';
    return redirect(target);
  }

  const response = await serveAsset(request, deps);
  attachCookies(response, resolved.rotatedCookies);
  return response;
}

function attachCookies(response: Response, cookies: string[] | undefined): void {
  if (!cookies) return;
  for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
}

/** Serves a Workers Assets response with the Worker's own security headers. */
async function serveAsset(request: Request, deps: RouterDeps): Promise<Response> {
  const assets = deps.env.ASSETS;
  if (!assets) {
    return plainText(503, 'Static assets are not available.');
  }
  try {
    const upstream = await assets.fetch(request);
    const headers = new Headers(upstream.headers);
    headers.set('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  } catch (error) {
    console.error('[crm-worker] asset fetch failed:', error instanceof Error ? error.name : 'unknown');
    return plainText(503, 'The page could not be loaded right now.');
  }
}
