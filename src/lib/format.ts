/**
 * Date rendering helpers (models.ts convention: all date display goes
 * through here). Deterministic formats, graceful on bad input.
 *
 * The active pattern comes from Settings > General (`general.dateFormat`).
 * The state layer calls `setDateFormatPreference()` whenever settings are
 * loaded or saved, so every list and detail view renders dates with the
 * stored choice. Unknown values fall back to the default instead of
 * throwing - a corrupt setting must never break a page.
 */

/** The five patterns offered in Settings > General. */
export type DateFormatPattern =
  | 'D MMM YYYY'
  | 'YYYY-MM-DD'
  | 'DD/MM/YYYY'
  | 'MM/DD/YYYY'
  | 'DD.MM.YYYY';

/** Settings > General lists the patterns in this order. */
export const DATE_FORMAT_PATTERNS: readonly DateFormatPattern[] = [
  'D MMM YYYY',
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'DD.MM.YYYY',
];

/** Matches the long-standing rendering (en-GB: '12 May 2026'). */
export const DEFAULT_DATE_FORMAT: DateFormatPattern = 'D MMM YYYY';

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
});

const RELATIVE_FORMAT = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });

let dateFormatPreference: DateFormatPattern = DEFAULT_DATE_FORMAT;

function isDateFormatPattern(value: unknown): value is DateFormatPattern {
  return typeof value === 'string' && (DATE_FORMAT_PATTERNS as readonly string[]).includes(value);
}

/**
 * Activates a stored date pattern (called by the state layer after settings
 * load or save). Anything that is not one of the five known patterns falls
 * back to the default. Returns the pattern now in effect.
 */
export function setDateFormatPreference(value: unknown): DateFormatPattern {
  dateFormatPreference = isDateFormatPattern(value) ? value : DEFAULT_DATE_FORMAT;
  return dateFormatPreference;
}

/** The pattern currently used by formatDate/formatDateTime. */
export function getDateFormatPreference(): DateFormatPattern {
  return dateFormatPreference;
}

function toDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Renders a date with an explicit pattern (defaults to the active one). */
function renderDate(date: Date, pattern: DateFormatPattern): string {
  const active = isDateFormatPattern(pattern) ? pattern : DEFAULT_DATE_FORMAT;
  if (active === 'D MMM YYYY') return DATE_FORMAT.format(date);
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  if (active === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
  if (active === 'DD/MM/YYYY') return `${day}/${month}/${year}`;
  if (active === 'MM/DD/YYYY') return `${month}/${day}/${year}`;
  return `${day}.${month}.${year}`; // DD.MM.YYYY
}

/** '12 May 2026' (or the active pattern from Settings > General). */
export function formatDate(iso: string, pattern: DateFormatPattern = dateFormatPreference): string {
  const date = toDate(iso);
  return date ? renderDate(date, pattern) : '—';
}

/** '12 May 2026, 14:30' - date part follows the active pattern, time stays local. */
export function formatDateTime(iso: string): string {
  const date = toDate(iso);
  if (!date) return '—';
  return `${renderDate(date, dateFormatPreference)}, ${TIME_FORMAT.format(date)}`;
}

/** '2 hours ago' / 'yesterday' style relative time. */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const date = toDate(iso);
  if (!date) return '—';
  const diffMs = date.getTime() - now.getTime();
  const abs = Math.abs(diffMs);
  const minutes = Math.round(abs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return RELATIVE_FORMAT.format(Math.sign(diffMs) * minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return RELATIVE_FORMAT.format(Math.sign(diffMs) * hours, 'hour');
  const days = Math.round(hours / 24);
  if (days < 30) return RELATIVE_FORMAT.format(Math.sign(diffMs) * days, 'day');
  return formatDate(iso);
}
