/**
 * `AuthService` backed by the CRM Worker's auth endpoints
 * (INTEGRATION_ARCHITECTURE.md §4).
 *
 * Tokens live in HttpOnly cookies set by the Worker; this client only
 * triggers the flows and mirrors the answers. The login page posts to
 * `/api/auth/login` itself so it can render its own field states, but it
 * shares the same endpoint and the same generic failure rules (review
 * note 5): a wrong password and a non-admin account are indistinguishable.
 */

import type { AdminUser } from '../../types/models';
import type { AuthResult, AuthSession, AuthService } from '../auth';

interface SessionPayload {
  user?: AdminUser | null;
  expiresAt?: string;
}

interface LoginPayload {
  user?: AdminUser;
  error?: { code?: string };
}

async function readPayload(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

export class SupabaseAuthService implements AuthService {
  private readonly listeners = new Set<(session: AuthSession | null) => void>();

  async signIn(email: string, password: string, remember: boolean): Promise<AuthResult> {
    let response: Response;
    try {
      response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CRM-Request': '1' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, password, remember }),
      });
    } catch {
      return { ok: false, user: null, error: 'unavailable' };
    }

    const payload = (await readPayload(response)) as LoginPayload | null;
    if (response.ok && payload && payload.user) {
      const session = sessionFrom(payload.user, null);
      this.notify(session);
      return { ok: true, user: payload.user, error: null };
    }

    if (response.status === 429 || payload?.error?.code === 'rate_limited') {
      return { ok: false, user: null, error: 'rate_limited' };
    }
    if (payload?.error?.code === 'invalid_credentials' || response.status === 401) {
      return { ok: false, user: null, error: 'invalid_credentials' };
    }
    return { ok: false, user: null, error: 'unavailable' };
  }

  async signOut(): Promise<void> {
    try {
      // Always 204: the Worker clears cookies and revokes the refresh token.
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CRM-Request': '1' },
        credentials: 'same-origin',
      });
    } catch {
      // Best effort: the local session is dropped either way.
    }
    this.notify(null);
  }

  async getSession(): Promise<AuthSession | null> {
    let response: Response;
    try {
      response = await fetch('/api/auth/session', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      return null;
    }

    if (response.status === 401) {
      this.notify(null);
      return null;
    }
    if (!response.ok) return null;

    const payload = (await readPayload(response)) as SessionPayload | null;
    if (!payload || !payload.user) {
      this.notify(null);
      return null;
    }

    const session = sessionFrom(payload.user, payload.expiresAt ?? null);
    this.notify(session);
    return session;
  }

  onChange(callback: (session: AuthSession | null) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  private notify(session: AuthSession | null): void {
    for (const listener of this.listeners) listener(session);
  }
}

function sessionFrom(user: AdminUser, expiresAt: string | null): AuthSession {
  const now = new Date().toISOString();
  return {
    userId: user.id,
    user,
    issuedAt: now,
    expiresAt: expiresAt ?? now,
  };
}

export const authService: AuthService = new SupabaseAuthService();
