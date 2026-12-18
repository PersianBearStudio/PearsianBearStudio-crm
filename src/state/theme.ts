import { getRepository } from '../services/repository';
import type { DensityPreference, ThemePreference } from '../types/models';
import { crmStore } from './crm-store';

/**
 * Persists the theme preference into `settings.appearance.theme` so the
 * stored key (written by scripts/theme.ts) and the settings record always
 * match. Pure state-layer work: no DOM, no storage keys here.
 */
export async function persistThemePreference(preference: ThemePreference): Promise<void> {
  const repo = getRepository();
  const current = crmStore.get().settings ?? (await repo.getSettings());

  if (current.appearance.theme === preference) {
    crmStore.set((state) => ({ ...state, settings: current }));
    return;
  }

  const nextSettings = {
    ...current,
    appearance: { ...current.appearance, theme: preference },
  };
  const saved = await repo.updateSettings(nextSettings);
  crmStore.set((state) => ({ ...state, settings: saved }));
}

/**
 * Same contract for the density preference: `settings.appearance.density`
 * must always match the `data-density` attribute / storage key written by
 * scripts/theme.ts (R4 rule, applied to the second appearance control).
 */
export async function persistDensityPreference(density: DensityPreference): Promise<void> {
  const repo = getRepository();
  const current = crmStore.get().settings ?? (await repo.getSettings());

  if (current.appearance.density === density) {
    crmStore.set((state) => ({ ...state, settings: current }));
    return;
  }

  const nextSettings = {
    ...current,
    appearance: { ...current.appearance, density },
  };
  const saved = await repo.updateSettings(nextSettings);
  crmStore.set((state) => ({ ...state, settings: saved }));
}
