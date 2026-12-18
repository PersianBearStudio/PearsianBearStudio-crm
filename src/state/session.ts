import { authService } from '../services/supabase/auth-client';
import type { AdminUser } from '../types/models';
import type { AuthSession } from '../services/auth';
import { crmStore } from './crm-store';

/**
 * Session state (ARCHITECTURE.md §5/§6): the single place pages read the
 * current session from.
 *
 * There is no local session store any more - `authService.getSession()`
 * asks the Worker, which verifies the access token (refreshing it when
 * needed) and answers with the profile from `admin_profiles`. The Worker
 * writes the `auth_sign_in` / `auth_sign_out` activity rows itself, so
 * this layer never fabricates audit data (INTEGRATION §4).
 */

/** Loads the server session into the store; returns it (null = signed out). */
export async function loadSession(): Promise<AuthSession | null> {
  const session = await authService.getSession();
  crmStore.set((state) => ({ ...state, session }));
  return session;
}

/** Admin profile for the signed-in session (header chip, account card). */
export function sessionUser(session: AuthSession | null): AdminUser | null {
  return session?.user ?? null;
}

/**
 * Signs out: the Worker revokes the refresh token at Supabase, writes the
 * `auth_sign_out` row and clears both cookies; we only drop the local
 * state so the next render shows the signed-out app shell.
 */
export async function signOutUser(): Promise<void> {
  await authService.signOut();
  crmStore.set((state) => ({ ...state, session: null }));
}
