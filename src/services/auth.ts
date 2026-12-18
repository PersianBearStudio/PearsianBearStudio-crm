import type { AdminUser } from '../types/models';

/**
 * Auth contract (ARCHITECTURE.md §6).
 *
 * The implementation talks to the CRM Worker (`/api/auth/*`) with
 * HttpOnly cookies; there is no localStorage session and no demo fallback
 * (INTEGRATION_ARCHITECTURE.md §4). Security is enforced by the Worker and
 * by RLS - this layer only mirrors what the server already decided.
 */
export interface AuthSession {
  userId: string;
  /** Signed-in admin profile straight from `admin_profiles`. */
  user: AdminUser | null;
  issuedAt: string;
  expiresAt: string;
}

export type AuthFailure =
  | 'invalid_credentials'
  | 'rate_limited'
  | 'locked_out'
  /** The server is unreachable or temporarily unavailable. */
  | 'unavailable';

export interface AuthResult {
  ok: boolean;
  user: AdminUser | null;
  error: AuthFailure | null;
}

export interface AuthService {
  signIn(email: string, password: string, remember: boolean): Promise<AuthResult>;
  signOut(): Promise<void>;
  getSession(): Promise<AuthSession | null>;
  /** Notifies subscribers when the session changes (sign in/out). */
  onChange(callback: (session: AuthSession | null) => void): () => void;
}
