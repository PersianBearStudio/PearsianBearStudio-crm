/**
 * Minimal PostgREST client for the CRM Worker (INTEGRATION_ARCHITECTURE.md §5).
 *
 * Every call carries the **admin's** access token as the bearer, so
 * PostgREST applies RLS a second time on top of the Worker's own checks.
 * The Worker never holds the secret key.
 */

import type { WorkerConfig } from './env.ts';
import { logServer } from './http.ts';

export interface RestResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
}

function restHeaders(config: WorkerConfig, accessToken: string, extra?: Record<string, string>): Headers {
  const headers = new Headers({
    apikey: config.publishableKey,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    ...extra,
  });
  return headers;
}

/** GET/POST/PATCH/DELETE against {SUPABASE_URL}/rest/v1/<path>. */
export async function restRequest<T>(
  config: WorkerConfig,
  accessToken: string,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    extraHeaders?: Record<string, string>;
  } = {},
  deps: { fetchImpl: typeof fetch } = {
    // Bind to the global scope: workerd rejects a detached `fetch`
    // ("Illegal invocation") when it is invoked as `deps.fetchImpl(...)`.
    fetchImpl: globalThis.fetch.bind(globalThis),
  },
): Promise<RestResult<T>> {
  const method = init.method ?? 'GET';
  let response: Response;
  try {
    response = await deps.fetchImpl(`${config.supabaseUrl}/rest/v1/${path}`, {
      method,
      headers: restHeaders(config, accessToken, init.extraHeaders),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch (error) {
    logServer('rest fetch failed', `${method} ${path} ${error instanceof Error ? error.name : 'unknown'}`);
    return { ok: false, status: 0, data: null };
  }

  if (response.status === 204) return { ok: response.ok, status: 204, data: null };

  let data: T | null = null;
  const text = await response.text();
  if (text !== '') {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    // Never forward upstream bodies to the client; log the route only.
    logServer('rest error', `${method} ${path} -> ${response.status}`);
    return { ok: false, status: response.status, data: null };
  }
  return { ok: true, status: response.status, data };
}

/** Upserts admin_profiles.last_login_at for the signed-in admin. */
export async function touchLastLogin(
  config: WorkerConfig,
  accessToken: string,
  userId: string,
  deps: { fetchImpl: typeof fetch },
): Promise<void> {
  await restRequest(
    config,
    accessToken,
    `admin_profiles?id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      body: { last_login_at: new Date().toISOString() },
      extraHeaders: { Prefer: 'return=minimal' },
    },
    deps,
  );
}

/**
 * Inserts an activity_logs row using the admin's token (RLS requires
 * is_crm_admin()). Best effort: an audit-write failure never blocks the
 * auth flow it describes.
 */
export async function insertActivity(
  config: WorkerConfig,
  accessToken: string,
  row: {
    type: string;
    actor_id: string;
    summary: string;
    inquiry_id?: string | null;
    customer_id?: string | null;
  },
  deps: { fetchImpl: typeof fetch },
): Promise<void> {
  await restRequest(
    config,
    accessToken,
    'activity_logs',
    { method: 'POST', body: row, extraHeaders: { Prefer: 'return=minimal' } },
    deps,
  );
}
