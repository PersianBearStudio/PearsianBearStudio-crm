/**
 * HTTP helpers for the CRM Worker: security headers, the safe error
 * contract, same-origin mutation guards and request size/content guards
 * (INTEGRATION_ARCHITECTURE.md §5, §10).
 *
 * Nothing in here ever leaks a Supabase response body or a stack trace:
 * upstream failures are logged server-side (without tokens/emails) and
 * answered with a generic code from the documented error contract.
 */

import type { WorkerConfig } from './env.ts';

/**
 * Byte-identical to public/_headers: Cloudflare _headers does not apply to
 * Worker-generated responses, so the Worker carries the same CSP itself.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

export type ApiErrorCode =
  | 'invalid_credentials'
  | 'rate_limited'
  | 'session_expired'
  | 'forbidden'
  | 'validation_failed'
  | 'not_found'
  | 'conflict'
  | 'upstream_unavailable'
  | 'server_error';

export interface ApiErrorBody {
  ok: false;
  error: { code: ApiErrorCode; message: string; fields?: Record<string, string> };
}

/** Maximum accepted JSON body for any /api mutation. */
export const MAX_BODY_BYTES = 64 * 1024;

/** Header the browser client must send on every mutating /api request. */
export const REQUEST_MARKER = 'X-CRM-Request';

const HTML_CACHE_CONTROL = 'no-store';

function baseHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(SECURITY_HEADERS);
  if (extra) {
    for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  }
  return headers;
}

/** JSON response with the security headers and `no-store` (API + HTML). */
export function json(data: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  const headers = baseHeaders(init.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', HTML_CACHE_CONTROL);
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers });
}

/** The one and only error shape the client is allowed to parse. */
export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  fields?: Record<string, string>,
  extraHeaders?: Record<string, string>,
): Response {
  const body: ApiErrorBody = {
    ok: false,
    error: fields ? { code, message, fields } : { code, message },
  };
  return json(body, { status, headers: extraHeaders });
}

/** 302 redirect carrying the security headers and no-store. */
export function redirect(location: string, extraHeaders?: Record<string, string>): Response {
  const headers = baseHeaders(extraHeaders);
  headers.set('Location', location);
  headers.set('Cache-Control', HTML_CACHE_CONTROL);
  return new Response(null, { status: 302, headers });
}

/** Plain text response (used only for the fail-closed 503 page). */
export function plainText(status: number, message: string): Response {
  const headers = baseHeaders();
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  headers.set('Cache-Control', HTML_CACHE_CONTROL);
  return new Response(message, { status, headers });
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Same-origin guard for every mutating /api request:
 *   - `Origin`, when present, must equal this request's origin;
 *   - `X-CRM-Request: 1` must be present (blocks simple cross-site forms).
 * Returns null when the request may proceed, otherwise a 403 Response.
 */
export function checkMutationGuard(request: Request): Response | null {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) {
    return apiError(403, 'forbidden', 'Cross-origin requests are not allowed.');
  }
  if (request.headers.get(REQUEST_MARKER) !== '1') {
    return apiError(403, 'forbidden', 'Missing request marker.');
  }
  return null;
}

export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

export type JsonReadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: Response };

/**
 * Content-type, size and JSON-shape guards shared by every /api handler.
 * A body that is not a JSON object is rejected before any validation runs.
 */
export async function readJsonObject(request: Request): Promise<JsonReadResult> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return {
      ok: false,
      response: apiError(400, 'validation_failed', 'Request body must be JSON.'),
    };
  }

  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return {
      ok: false,
      response: apiError(413, 'validation_failed', 'Request body is too large.'),
    };
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return {
      ok: false,
      response: apiError(400, 'validation_failed', 'Request body could not be read.'),
    };
  }
  if (text.length > MAX_BODY_BYTES) {
    return {
      ok: false,
      response: apiError(413, 'validation_failed', 'Request body is too large.'),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      response: apiError(400, 'validation_failed', 'Request body is not valid JSON.'),
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      response: apiError(400, 'validation_failed', 'Request body must be a JSON object.'),
    };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

/**
 * Escapes a value for use inside a PostgREST filter so a search string can
 * never inject `&`, `,` or parentheses into the query string.
 */
export function escapePostgrestValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/&/g, '%26')
    .replace(/,/g, '%2C')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

/** Safe logging: never tokens, passwords or full request bodies. */
export function logServer(what: string, detail?: string): void {
  if (detail) {
    console.error(`[crm-worker] ${what}: ${detail}`);
  } else {
    console.error(`[crm-worker] ${what}`);
  }
}

/** Generic upstream failure mapping (never forwards the upstream body). */
export function upstreamUnavailable(config: WorkerConfig | null): Response {
  void config;
  return apiError(503, 'upstream_unavailable', 'The database service is unavailable right now. Please try again.');
}
