import { STORAGE_KEYS } from '../lib/keys';
import type { DensityPreference, ThemePreference } from '../types/models';

/**
 * Theme behaviour (ARCHITECTURE.md §7).
 *
 * Reading the stored preference at pre-paint is done ONLY by
 * public/theme-init.js (external file, no flash). This module handles the
 * interactive side: resolving `system`, toggling, and persisting.
 *
 * Key names come from lib/keys.ts - importing the repository here would
 * drag the whole data layer into every page bundle that shows a theme
 * button.
 *
 * `setThemePreference` is the single writer for theme state: it updates the
 * storage key AND the settings record together, so the header toggle and
 * the future Settings > Appearance control can never disagree.
 */

export function resolveTheme(preference: ThemePreference | null): 'dark' | 'light' {
  if (preference === 'dark' || preference === 'light') return preference;
  if (preference === 'system' && typeof window !== 'undefined') {
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }
  return 'dark';
}

export function storedTheme(): ThemePreference {
  if (typeof window === 'undefined') return 'dark';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.theme);
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw;
  } catch {
    /* storage blocked: default to dark */
  }
  return 'dark';
}

export function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-theme', theme);
}

function writeThemeKey(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.theme, preference);
  } catch {
    /* storage blocked: theme still applies for this page view */
  }
}

/**
 * Persists a theme preference everywhere it lives: the storage key read by
 * theme-init.js AND `settings.appearance.theme` in the repository. Returns
 * only after the settings record is saved (or the attempt failed safely).
 */
export async function setThemePreference(preference: ThemePreference): Promise<void> {
  applyTheme(resolveTheme(preference));
  writeThemeKey(preference);
  try {
    const { persistThemePreference } = await import('../state/theme');
    await persistThemePreference(preference);
  } catch (error) {
    console.info('[crm] theme preference applied, settings record not updated:', error);
  }
}

/** Header toggle: explicit dark <-> light, then sync the settings record. */
export function toggleTheme(): 'dark' | 'light' {
  const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = current === 'light' ? 'dark' : 'light';
  applyTheme(next);
  writeThemeKey(next);
  void setThemePreference(next).catch(() => undefined);
  return next;
}

/** Called once per page from the header component. */
export function initThemeToggle(): void {
  const button = document.getElementById('theme-toggle');
  button?.addEventListener('click', () => {
    toggleTheme();
  });
}

// --- Density (Settings > Appearance) - same contract as the theme (R4) ---

export function storedDensity(): DensityPreference {
  if (typeof window === 'undefined') return 'comfortable';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.density);
    if (raw === 'comfortable' || raw === 'compact') return raw;
  } catch {
    /* storage blocked: default to comfortable */
  }
  return 'comfortable';
}

export function applyDensity(density: DensityPreference): void {
  document.documentElement.setAttribute('data-density', density);
}

function writeDensityKey(density: DensityPreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.density, density);
  } catch {
    /* storage blocked: density still applies for this page view */
  }
}

/**
 * Persists the density preference everywhere it lives: the storage key
 * read by theme-init.js AND `settings.appearance.density` in the
 * repository, so the two can never disagree (same rule as the theme).
 */
export async function setDensityPreference(density: DensityPreference): Promise<void> {
  applyDensity(density);
  writeDensityKey(density);
  try {
    const { persistDensityPreference } = await import('../state/theme');
    await persistDensityPreference(density);
  } catch (error) {
    console.info('[crm] density applied, settings record not updated:', error);
  }
}
