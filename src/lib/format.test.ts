import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DATE_FORMAT_PATTERNS,
  DEFAULT_DATE_FORMAT,
  formatDate,
  formatDateTime,
  getDateFormatPreference,
  setDateFormatPreference,
} from './format.ts';

/**
 * Unit tests for the Settings > General date-format preference (review F1).
 * Noon local time so the calendar date is the same in every time zone the
 * test machine could be in.
 */

const SAMPLE = '2026-05-12T14:30:00';

const EXPECTED: Record<string, string> = {
  'D MMM YYYY': '12 May 2026',
  'YYYY-MM-DD': '2026-05-12',
  'DD/MM/YYYY': '12/05/2026',
  'MM/DD/YYYY': '05/12/2026',
  'DD.MM.YYYY': '12.05.2026',
};

test('default preference renders the long-standing D MMM YYYY format', () => {
  assert.strictEqual(getDateFormatPreference(), DEFAULT_DATE_FORMAT);
  assert.strictEqual(formatDate(SAMPLE), '12 May 2026');
});

test('all five patterns map to the expected rendering', () => {
  assert.strictEqual(DATE_FORMAT_PATTERNS.length, 5);
  for (const pattern of DATE_FORMAT_PATTERNS) {
    const active = setDateFormatPreference(pattern);
    assert.strictEqual(active, pattern, `setter accepts ${pattern}`);
    assert.strictEqual(getDateFormatPreference(), pattern);
    assert.strictEqual(formatDate(SAMPLE), EXPECTED[pattern], `formatDate for ${pattern}`);
  }
  setDateFormatPreference(DEFAULT_DATE_FORMAT);
});

test('invalid preference values fall back to the default', () => {
  assert.strictEqual(setDateFormatPreference('banana'), DEFAULT_DATE_FORMAT);
  assert.strictEqual(setDateFormatPreference(''), DEFAULT_DATE_FORMAT);
  assert.strictEqual(setDateFormatPreference(42), DEFAULT_DATE_FORMAT);
  assert.strictEqual(setDateFormatPreference(null), DEFAULT_DATE_FORMAT);
  assert.strictEqual(setDateFormatPreference(undefined), DEFAULT_DATE_FORMAT);
  assert.strictEqual(formatDate(SAMPLE), '12 May 2026');
});

test('formatDateTime keeps the local time and follows the date pattern', () => {
  setDateFormatPreference('YYYY-MM-DD');
  assert.strictEqual(formatDateTime(SAMPLE), '2026-05-12, 14:30');
  setDateFormatPreference('DD.MM.YYYY');
  assert.strictEqual(formatDateTime(SAMPLE), '12.05.2026, 14:30');
  setDateFormatPreference(DEFAULT_DATE_FORMAT);
  assert.strictEqual(formatDateTime(SAMPLE), '12 May 2026, 14:30');
});

test('invalid dates render an em dash in every pattern', () => {
  for (const pattern of DATE_FORMAT_PATTERNS) {
    setDateFormatPreference(pattern);
    assert.strictEqual(formatDate('not-a-date'), '—', `formatDate for ${pattern}`);
    assert.strictEqual(formatDateTime('not-a-date'), '—', `formatDateTime for ${pattern}`);
  }
  setDateFormatPreference(DEFAULT_DATE_FORMAT);
});
