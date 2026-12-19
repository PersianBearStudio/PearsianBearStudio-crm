/**
 * PersianBearStudio CRM — Cloudflare Worker entry point
 * ----------------------------------------------------
 * Serves the static Astro build through Workers Assets, gates HTML behind
 * the Supabase session, and exposes the same-origin /api surface.
 * Architecture: INTEGRATION_ARCHITECTURE.md §2/§4.
 */

import { handleRequest, type RouterDeps } from './router.ts';
import type { WorkerEnv } from './env.ts';

export interface CloudflareExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/**
 * Wraps a `[[ratelimits]]` binding into the simple
 * `key -> boolean` predicate the handlers use. A missing binding fails
 * open (documented in DEPLOYMENT.md): local unit tests run without one,
 * and Cloudflare enforces the limit in production.
 */
function rateLimiterFrom(binding: WorkerEnv['AUTH_RATE_LIMITER']): ((key: string) => Promise<boolean>) | undefined {
  if (!binding) return undefined;
  return async (key: string) => {
    try {
      const result = await binding.limit({ key });
      return result.success;
    } catch {
      return true;
    }
  };
}

const worker = {
  async fetch(request: Request, env: WorkerEnv, _ctx: CloudflareExecutionContext): Promise<Response> {
    const deps: RouterDeps = {
      env,
      // workerd rejects a detached `fetch` with "Illegal invocation"
      // (`deps.fetchImpl(...)` would run it with the wrong `this`), so bind
      // it to the global scope before handing it to the handlers.
      fetchImpl: globalThis.fetch.bind(globalThis),
      rateLimit: rateLimiterFrom(env.AUTH_RATE_LIMITER),
      apiRateLimit: rateLimiterFrom(env.API_RATE_LIMITER),
    };
    return handleRequest(request, deps);
  },
};

export default worker;
