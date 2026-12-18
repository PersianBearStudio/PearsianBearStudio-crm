/**
 * Shared plumbing for the resource handlers (INTEGRATION_ARCHITECTURE.md §5).
 *
 * Every resource handler:
 *   1. resolves the admin session (transparent refresh included),
 *   2. runs the per-user API rate limit,
 *   3. does its work with the admin's own JWT (RLS applies),
 *   4. writes exactly one activity row for a mutation, actor = JWT user id,
 *   5. answers with the one error shape the client understands,
 *   6. attaches any rotated cookies from step 1.
 */

import type { WorkerConfig } from '../env.ts';
import { apiError, escapePostgrestValue, json, logServer } from '../http.ts';
import { parseCookies, resolveSession, sessionExpired, type ResolvedSession } from '../auth.ts';
import { insertActivity } from '../supabase.ts';
import { issueSummary, type ValidationIssue } from '../../lib/record-validation.ts';
import type { HandlerDeps } from './auth.ts';

export interface ResourceDeps extends HandlerDeps {
  /** Per-admin-user API budget (120 req / 60 s). */
  apiRateLimit?: (key: string) => Promise<boolean>;
}

export type SessionResult =
  | { ok: true; session: ResolvedSession }
  | { ok: false; response: Response };

/**
 * Loader outcome for a single record: found, explicitly absent, or an
 * upstream failure that must surface as its own status code instead of a
 * misleading 404.
 */
export type LoadResult<T> = { ok: true; value: T | null } | { ok: false; response: Response };

/** Resolves the admin session for a protected /api request. */
export async function requireSession(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<SessionResult> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const session = await resolveSession(config, cookies, deps);
  if (!session) return { ok: false, response: sessionExpired() };

  if (deps.apiRateLimit) {
    const allowed = await deps.apiRateLimit(`api:${session.user.id}`);
    if (!allowed) {
      return {
        ok: false,
        response: apiError(429, 'rate_limited', 'Too many requests. Please slow down.', undefined, {
          'Retry-After': '60',
        }),
      };
    }
  }

  return { ok: true, session };
}

/**
 * Sends a response, carrying the Set-Cookie headers produced by a
 * transparent refresh (review note 4: rotation must reach the browser on
 * every path that can rotate, not just the explicit refresh endpoint).
 */
export function respond(session: ResolvedSession, response: Response): Response {
  if (session.rotatedCookies) {
    for (const cookie of session.rotatedCookies) response.headers.append('Set-Cookie', cookie);
  }
  return response;
}

/** 404 in the shared error contract. */
export function notFound(what: string): Response {
  return apiError(404, 'not_found', `${what} was not found.`);
}

/** 409 in the shared error contract (system templates, duplicate keys). */
export function conflict(message: string): Response {
  return apiError(409, 'conflict', message);
}

/** Validation failure with the per-field messages the forms render. */
export function validationError(issues: readonly ValidationIssue[]): Response {
  const fields: Record<string, string> = {};
  for (const issue of issues) fields[issue.field] = issue.message;
  return apiError(400, 'validation_failed', issueSummary(issues), fields);
}

/** Maps a PostgREST error status onto the shared contract (never a body). */
export function restFailure(status: number, what: string): Response {
  if (status === 404) return notFound(what);
  if (status === 409) return apiError(409, 'conflict', `${what} conflicts with an existing record.`);
  if (status === 400 || status === 422) {
    return apiError(400, 'validation_failed', `The submitted ${what.toLowerCase()} data is not valid.`);
  }
  if (status === 401 || status === 403) {
    // RLS refused the write: the session is fine, the record is not writable.
    return apiError(403, 'forbidden', 'This change is not permitted.');
  }
  logServer('rest failure', `${what} -> ${status}`);
  return apiError(503, 'upstream_unavailable', 'The database service is unavailable right now. Please try again.');
}

/** Wraps a successful read in the standard `{ ok: true, data }` envelope. */
export function ok(data: unknown, extraHeaders?: Record<string, string>): Response {
  return json({ ok: true, data }, extraHeaders ? { headers: extraHeaders } : {});
}

/** Reads `:id` from a path like /api/inquiries/INQ-2026-0001. */
export function idFromPath(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  if (rest === '' || rest.includes('/')) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return null;
  }
}

// --- PostgREST query building -------------------------------------------

/**
 * Percent-encodes a filter value down to unreserved characters so a user
 * string can never inject `&`, `,`, `(`, `)`, `#` or a LIKE wildcard into
 * the PostgREST query string (INTEGRATION §5, "escaped PostgREST filters").
 */
export function encodeFilter(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * `or=(col.ilike.*term*,...)` for the free-text search. `*` and `%` are
 * stripped from the term first because they are the LIKE wildcards, then
 * everything else is percent-encoded.
 */
export function searchFilter(columns: readonly string[], raw: string): string {
  const cleaned = raw.trim().replace(/[*%]/g, '');
  if (cleaned === '') return '';
  const term = encodeFilter(cleaned.toLowerCase());
  return `or=(${columns.map((column) => `${column}.ilike.*${term}*`).join(',')})`;
}

/** Joins non-empty query parts with `&` (each part already encoded). */
export function queryString(parts: readonly string[]): string {
  const usable = parts.filter((part) => part !== '');
  return usable.length > 0 ? `?${usable.join('&')}` : '';
}

// --- Activity audit -------------------------------------------------------

export interface ActivityRow {
  type: string;
  summary: string;
  inquiryId?: string | null;
  customerId?: string | null;
}

/**
 * Writes exactly one activity_logs row for a mutation, actor = the
 * Supabase user id behind the JWT (review note 1). Best effort by design:
 * a failed audit write is logged server-side and never turns a completed
 * mutation into an error response.
 */
export async function recordActivity(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
  row: ActivityRow,
): Promise<void> {
  try {
    await insertActivity(
      config,
      session.accessToken,
      {
        type: row.type,
        actor_id: session.user.id,
        summary: row.summary,
        inquiry_id: row.inquiryId ?? null,
        customer_id: row.customerId ?? null,
      },
      deps,
    );
  } catch (error) {
    logServer('activity write failed', error instanceof Error ? error.name : 'unknown');
  }
}

/** First element of a PostgREST array response, or null. */
export function firstRow<T>(rows: T[] | null | undefined): T | null {
  if (!rows || rows.length === 0) return null;
  const row = rows[0];
  return row === undefined ? null : row;
}

/** Re-exported so handlers do not each import the escape helper. */
export { escapePostgrestValue };
