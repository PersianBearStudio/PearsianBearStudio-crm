/**
 * localStorage key names in one place (ARCHITECTURE.md §5).
 *
 * Only client-side *preferences* live in storage: the theme and density
 * applied by `public/theme-init.js` before any module loads. Sessions,
 * records and settings are server state (HttpOnly cookies + Supabase) and
 * must never be written here.
 *
 * This module must stay dependency-free so the theme bootstrap imports it
 * without dragging the repository into its bundle.
 *
 * `public/theme-init.js` repeats the theme key literally because it runs
 * before any module loads - keep the two in sync if a key ever changes.
 */
export const STORAGE_KEYS = {
  /** Theme preference: 'dark' | 'light' | 'system'. */
  theme: 'pbs.crm.theme',
  /** Density preference: 'comfortable' | 'compact'. */
  density: 'pbs.crm.density',
} as const;
