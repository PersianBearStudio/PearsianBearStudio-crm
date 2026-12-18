/**
 * Settings resource (INTEGRATION_ARCHITECTURE.md §5, §6).
 *
 *   GET /api/settings   stored preferences + a REAL integration probe
 *   PUT /api/settings   persists general/appearance/notifications only
 *
 * Review note 3: `integrations` is never stored as a claim. Supabase is
 * "connected" because this very request reached the database; Website API
 * is "connected" only when `crm_integration_status` reports the sync
 * trigger; Gmail and Telegram stay `not_connected` because nothing sends
 * or pushes from this CRM.
 */

import type { WorkerConfig } from '../env.ts';
import type { ResolvedSession } from '../auth.ts';
import type { CRMSettings, DensityPreference, ThemePreference } from '../../types/models.ts';
import { DATE_FORMAT_PATTERNS, type DateFormatPattern } from '../../lib/format.ts';
import { emailIssue, requiredIssue, type ValidationIssue } from '../../lib/record-validation.ts';
import { mapSettings, withIntegrations } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import { readJsonObject } from '../http.ts';
import {
  firstRow,
  notFound,
  ok,
  recordActivity,
  requireSession,
  respond,
  restFailure,
  validationError,
  type ResourceDeps,
} from './shared.ts';

const PREFIX = '/api/settings';
const SETTINGS_ID = 1;

const THEMES: readonly ThemePreference[] = ['dark', 'light', 'system'];
const DENSITIES: readonly DensityPreference[] = ['comfortable', 'compact'];

interface SettingsRow {
  general?: unknown;
  appearance?: unknown;
  notifications?: unknown;
}

interface IntegrationProbe {
  websiteSyncInstalled: boolean;
  syncFailureCount: number;
  /** False when the status view itself could not be read. */
  verified: boolean;
}

const UNKNOWN_PROBE: IntegrationProbe = {
  websiteSyncInstalled: false,
  syncFailureCount: 0,
  verified: false,
};

export async function handleSettings(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<Response> {
  const gate = await requireSession(request, config, deps);
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  if (url.pathname !== PREFIX) return notFound('This endpoint');

  const method = request.method.toUpperCase();
  if (method === 'GET') return respond(session, await getSettings(config, session, deps));
  if (method === 'PUT') return respond(session, await putSettings(request, config, session, deps));
  return notFound('This endpoint');
}

/** Reads the single settings row (null when the row is missing). */
async function readSettingsRow(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<{ ok: true; row: SettingsRow | null } | { ok: false; response: Response }> {
  const result = await restRequest<SettingsRow[]>(
    config,
    session.accessToken,
    `crm_settings?id=eq.${SETTINGS_ID}&limit=1`,
    {},
    deps,
  );
  if (!result.ok) return { ok: false, response: restFailure(result.status, 'Settings') };
  return { ok: true, row: result.data && result.data[0] ? result.data[0] : null };
}

/**
 * Probes `crm_integration_status` (created by migration 0011): whether the
 * website sync trigger really exists and how many failures it logged.
 * A failed probe is reported as "not verified" instead of a guess.
 */
async function probeIntegrations(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<IntegrationProbe> {
  const result = await restRequest<{ website_sync_installed?: unknown; sync_failure_count?: unknown }[]>(
    config,
    session.accessToken,
    'crm_integration_status?select=website_sync_installed,sync_failure_count&limit=1',
    {},
    deps,
  );
  if (!result.ok || !result.data) return UNKNOWN_PROBE;
  const row = firstRow(result.data);
  if (!row) return UNKNOWN_PROBE;
  return {
    websiteSyncInstalled: row.website_sync_installed === true,
    syncFailureCount: typeof row.sync_failure_count === 'number' ? row.sync_failure_count : 0,
    verified: true,
  };
}

type SettingsResult = { ok: true; settings: CRMSettings } | { ok: false; response: Response };

async function buildSettings(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<SettingsResult> {
  const stored = await readSettingsRow(config, session, deps);
  if (!stored.ok) return stored;
  const probe = await probeIntegrations(config, session, deps);
  return { ok: true, settings: withIntegrations(mapSettings(stored.row), probe) };
}

async function getSettings(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const built = await buildSettings(config, session, deps);
  return built.ok ? ok(built.settings) : built.response;
}

async function putSettings(
  request: Request,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;
  const body = read.body;

  const general = (typeof body.general === 'object' && body.general !== null ? body.general : {}) as Record<
    string,
    unknown
  >;
  const appearance = (typeof body.appearance === 'object' && body.appearance !== null
    ? body.appearance
    : {}) as Record<string, unknown>;
  const notifications = (typeof body.notifications === 'object' && body.notifications !== null
    ? body.notifications
    : {}) as Record<string, unknown>;

  const issues: (ValidationIssue | null)[] = [];
  const studioName = typeof general.studioName === 'string' ? general.studioName.trim() : '';
  const contactEmail = typeof general.contactEmail === 'string' ? general.contactEmail.trim() : '';
  issues.push(requiredIssue(studioName, 'studioName', 'Studio name'));
  issues.push(emailIssue(contactEmail, 'contactEmail'));

  const theme = THEMES.includes(appearance.theme as ThemePreference)
    ? (appearance.theme as ThemePreference)
    : null;
  if (theme === null) issues.push({ field: 'theme', message: 'Choose a valid theme.' });

  const density = DENSITIES.includes(appearance.density as DensityPreference)
    ? (appearance.density as DensityPreference)
    : null;
  if (density === null) issues.push({ field: 'density', message: 'Choose a valid density.' });

  const dateFormat = DATE_FORMAT_PATTERNS.includes(general.dateFormat as DateFormatPattern)
    ? (general.dateFormat as DateFormatPattern)
    : null;
  if (dateFormat === null) {
    issues.push({ field: 'dateFormat', message: 'Choose a valid date format.' });
  }

  const usable = issues.filter((issue): issue is ValidationIssue => issue !== null);
  if (usable.length > 0) return validationError(usable);

  const timezone =
    typeof general.timezone === 'string' && general.timezone.trim() !== ''
      ? general.timezone.trim()
      : 'Europe/Warsaw';

  const stored: SettingsRow = {
    general: { studioName, contactEmail, timezone, dateFormat },
    appearance: { theme, density },
    notifications: {
      emailOnNewInquiry: notifications.emailOnNewInquiry === true,
      dailyDigest: notifications.dailyDigest === true,
      telegramAlerts: notifications.telegramAlerts === true,
    },
  };

  // Upsert the single row; `integrations` is always written as an empty
  // object because the read path recomputes it from a live probe.
  const saved = await restRequest<SettingsRow[]>(
    config,
    session.accessToken,
    'crm_settings',
    {
      method: 'POST',
      body: { id: SETTINGS_ID, ...stored, integrations: {} },
      extraHeaders: { Prefer: 'resolution=merge-duplicates,return=representation' },
    },
    deps,
  );
  if (!saved.ok || !saved.data || saved.data.length === 0) {
    return restFailure(saved.status, 'Settings');
  }

  await recordActivity(config, session, deps, {
    type: 'settings_updated',
    summary: 'CRM settings updated.',
  });

  const built = await buildSettings(config, session, deps);
  return built.ok ? ok(built.settings) : built.response;
}
