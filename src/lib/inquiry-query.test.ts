import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LIST_PARAMS,
  PAGE_SIZE,
  buildListSearch,
  paginate,
  parseListParams,
  projectTypes,
  sortToQuery,
} from './inquiry-query.ts';
import type { Inquiry, InquiryStatus } from '../types/models.ts';

/**
 * Unit tests for the inquiry list helpers: filter-state parsing (the
 * "filtering" half - what the URL is allowed to request), sort mapping
 * and pagination. Run with:
 *   npm test   (node --test, Node >= 22.18 strips types natively)
 */

function makeInquiry(id: string, projectType: string, status: InquiryStatus): Inquiry {
  return {
    id,
    fullName: `Person ${id}`,
    email: `${id.toLowerCase()}@example.com`,
    companyName: null,
    projectType,
    projectDescription: 'Description',
    targetAudience: 'Audience',
    currentWebsiteUrl: null,
    customerProblem: 'Problem',
    expectedTimeline: '4 weeks',
    budget: 'EUR 5,000',
    additionalDetails: null,
    status,
    internalNotes: '',
    submittedAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    customerId: null,
  };
}

test('parseListParams returns defaults for an empty query string', () => {
  assert.deepStrictEqual(parseListParams(''), DEFAULT_LIST_PARAMS);
  assert.deepStrictEqual(parseListParams('?utm_source=x'), DEFAULT_LIST_PARAMS);
});

test('parseListParams accepts valid filters and rejects junk', () => {
  const parsed = parseListParams('?q=sara&status=in_progress&type=Website+design&sort=name&page=3');
  assert.deepStrictEqual(parsed, {
    search: 'sara',
    status: 'in_progress',
    projectType: 'Website design',
    sort: 'name',
    page: 3,
  });

  // Invalid values fall back to safe defaults instead of throwing.
  const junk = parseListParams('?status=banana&sort=random&page=-4');
  assert.strictEqual(junk.status, 'all');
  assert.strictEqual(junk.sort, 'newest');
  assert.strictEqual(junk.page, 1);

  const notANumber = parseListParams('?page=abc');
  assert.strictEqual(notANumber.page, 1);
});

test('buildListSearch omits defaults and round-trips through parse', () => {
  assert.strictEqual(buildListSearch(DEFAULT_LIST_PARAMS), '');

  const params = {
    search: 'omid',
    status: 'resolved' as InquiryStatus,
    projectType: 'Mobile app',
    sort: 'updated' as const,
    page: 2,
  };
  const search = buildListSearch(params);
  assert.ok(search.startsWith('?'));
  assert.ok(search.includes('q=omid'));
  assert.ok(search.includes('status=resolved'));
  assert.deepStrictEqual(parseListParams(search), params);
});

test('sortToQuery maps every sort key to a repository query', () => {
  assert.deepStrictEqual(sortToQuery('newest'), { sort: 'submittedAt', order: 'desc' });
  assert.deepStrictEqual(sortToQuery('oldest'), { sort: 'submittedAt', order: 'asc' });
  assert.deepStrictEqual(sortToQuery('updated'), { sort: 'updatedAt', order: 'desc' });
  assert.deepStrictEqual(sortToQuery('name'), { sort: 'fullName', order: 'asc' });
  assert.deepStrictEqual(sortToQuery('status'), { sort: 'status', order: 'asc' });
});

test('paginate slices pages, clamps stale pages and handles empty input', () => {
  const items = Array.from({ length: PAGE_SIZE + 3 }, (_, index) => index + 1);

  const first = paginate(items, 1);
  assert.strictEqual(first.totalPages, 2);
  assert.strictEqual(first.page, 1);
  assert.strictEqual(first.items.length, PAGE_SIZE);
  assert.strictEqual(first.items[0], 1);

  const second = paginate(items, 2);
  assert.strictEqual(second.items.length, 3);
  assert.strictEqual(second.items[0], PAGE_SIZE + 1);

  // A stale ?page=99 clamps to the last page instead of rendering nothing.
  const clamped = paginate(items, 99);
  assert.strictEqual(clamped.page, 2);
  assert.strictEqual(clamped.items.length, 3);

  // Empty input still reports one (empty) page - no NaN, no crash.
  const empty = paginate([], 5);
  assert.strictEqual(empty.totalPages, 1);
  assert.strictEqual(empty.page, 1);
  assert.deepStrictEqual(empty.items, []);
});

test('projectTypes returns distinct types, alphabetical', () => {
  const inquiries = [
    makeInquiry('A', 'Website design', 'pending_review'),
    makeInquiry('B', 'Mobile app', 'in_progress'),
    makeInquiry('C', 'Website design', 'closed'),
    makeInquiry('D', 'Brand identity', 'resolved'),
  ];
  assert.deepStrictEqual(projectTypes(inquiries), [
    'Brand identity',
    'Mobile app',
    'Website design',
  ]);
  assert.deepStrictEqual(projectTypes([]), []);
});
