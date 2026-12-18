/**
 * The one HTTP door between the UI and the CRM Worker API
 * (INTEGRATION_ARCHITECTURE.md §5).
 *
 * Rules enforced here:
 *   - same-origin cookie credentials only; no token ever appears in JS;
 *   - every mutation carries `X-CRM-Request: 1` (the Worker rejects
 *     cross-origin or marker-less mutations with 403 before auth);
 *   - the `{ ok:false, error:{ code, message } }` envelope is translated
 *     into a typed `CrmError` so views keep their existing catch blocks;
 *   - a `session_expired` answer sends the browser to `/login/?expired=1`
 *     with the honest expiry banner (review note 6).
 */

import { CrmError, type CrmErrorCode } from '../repository';

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiCallOptions {
  method?: ApiMethod;
  body?: unknown;
}

interface ApiEnvelope {
  ok?: boolean;
  data?: unknown;
  error?: { code?: string; message?: string; fields?: Record<string, string> };
}

const MUTATING: ReadonlySet<ApiMethod> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const FALLBACK_MESSAGES: Record<CrmErrorCode, string> = {
  validation: 'Some of the details you entered are not valid.',
  not_found: 'That record was not found.',
  conflict: 'That change conflicts with an existing record.',
  unauthorized: 'Your session has expired. Please sign in again.',
  rate_limited: 'Too many requests. Please wait a moment and try again.',
  storage: 'The database service is unavailable right now. Please try again.',
};

/** Server error code -> the repository error code the UI understands. */
function mapErrorCode(status: number, code: string | undefined): CrmErrorCode {
  switch (code) {
    case 'validation_failed':
      return 'validation';
    case 'not_found':
      return 'not_found';
    case 'conflict':
      return 'conflict';
    case 'rate_limited':
      return 'rate_limited';
    case 'session_expired':
    case 'forbidden':
      return 'unauthorized';
    default:
      break;
  }
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422) return 'validation';
  return 'storage';
}

/**
 * Session expiry is a server decision: the Worker says `session_expired`,
 * and the browser must land on the login page with the banner, not on an
 * empty app shell. Never fires for the sign-in form itself.
 */
function redirectToLogin(): void {
  if (typeof window === 'undefined') return;
  const { pathname } = window.location;
  if (pathname.startsWith('/login')) return;
  window.location.assign('/login/?expired=1');
}

/**
 * Calls `/api<path>` and returns the envelope's `data`.
 * Throws `CrmError` for every non-success answer, including network
 * failures (which map to `storage`, the "backend unavailable" code).
 */
export async function apiRequest<T>(path: string, options: ApiCallOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (MUTATING.has(method)) headers['X-CRM-Request'] = '1';
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new CrmError('storage', FALLBACK_MESSAGES.storage);
  }

  // 204 No Content (logout) carries no envelope.
  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let payload: ApiEnvelope | null = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text) as ApiEnvelope;
    } catch {
      payload = null;
    }
  }

  if (response.ok && payload && payload.ok === true) return payload.data as T;

  const upstream = payload && payload.error ? payload.error : undefined;
  const code = mapErrorCode(response.status, upstream?.code);
  if (upstream?.code === 'session_expired') redirectToLogin();
  throw new CrmError(code, upstream?.message ?? FALLBACK_MESSAGES[code]);
}
