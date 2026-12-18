/**
 * Worker environment and configuration (INTEGRATION_ARCHITECTURE.md §4).
 *
 * Fail closed: without ADMIN_EMAIL (and the Supabase project URL +
 * publishable key) the Worker refuses every request with 503 instead of
 * serving an unauthenticated CRM shell.
 */

/** Cloudflare Rate Limiting binding (`[[ratelimits]]` in wrangler.toml). */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Workers Assets binding (`[assets]` in wrangler.toml). */
export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  ADMIN_EMAIL?: string;
  AUTH_RATE_LIMITER?: RateLimitBinding;
  API_RATE_LIMITER?: RateLimitBinding;
  ASSETS?: AssetsBinding;
}

export interface WorkerConfig {
  supabaseUrl: string;
  publishableKey: string;
  adminEmail: string;
}

export type ConfigResolution =
  | { ok: true; config: WorkerConfig }
  | { ok: false; message: string };

/**
 * Resolves and validates the runtime configuration.
 *
 * `ADMIN_EMAIL` unset/blank is the documented fail-closed case (503, no
 * access). Missing Supabase URL/key is treated the same way: there is no
 * honest fallback backend.
 */
export function resolveConfig(env: WorkerEnv): ConfigResolution {
  const adminEmail = (env.ADMIN_EMAIL ?? '').trim();
  const supabaseUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const publishableKey = (env.SUPABASE_PUBLISHABLE_KEY ?? '').trim();

  if (adminEmail === '') {
    return {
      ok: false,
      message: 'ADMIN_EMAIL is not configured on this server.',
    };
  }
  if (supabaseUrl === '' || publishableKey === '') {
    return {
      ok: false,
      message: 'SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not configured on this server.',
    };
  }
  if (!/^https?:\/\//.test(supabaseUrl)) {
    return { ok: false, message: 'SUPABASE_URL must be an http(s) URL.' };
  }

  return { ok: true, config: { supabaseUrl, publishableKey, adminEmail } };
}
