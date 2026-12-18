import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countByStatus,
  monthlyInquiryStats,
  recentActivity,
  recentInquiries,
  statusDistribution,
  totalInquiries,
} from './dashboard-stats.ts';
import type { ActivityLog, Inquiry, InquiryStatus } from '../types/models.ts';

/**
 * Unit tests for the pure dashboard helpers (brief 6B). Run with:
 *   npm test   (node --test, Node >= 22.18 strips types natively)
 */

let seq = 0;

function makeInquiry(
  status: InquiryStatus,
  submittedAt: string,
  overrides: Partial<Inquiry> = {},
): Inquiry {
  seq += 1;
  return {
    id: `INQ-2026-${String(seq).padStart(4, '0')}`,
    fullName: `Person ${seq}`,
    email: `person${seq}@example.com`,
    companyName: null,
    projectType: 'Website design',
    projectDescription: 'Description',
    targetAudience: 'Audience',
    currentWebsiteUrl: null,
    customerProblem: 'Problem',
    expectedTimeline: '4 weeks',
    budget: 'EUR 5,000',
    additionalDetails: null,
    status,
    internalNotes: '',
    submittedAt,
    updatedAt: submittedAt,
    customerId: null,
    ...overrides,
  };
}

function makeActivity(id: string, createdAt: string): ActivityLog {
  return {
    id,
    type: 'inquiry_created',
    actorId: 'USR-001',
    inquiryId: null,
    customerId: null,
    summary: `Activity ${id}`,
    createdAt,
  };
}

test('countByStatus counts every status and is zero for empty input', () => {
  const inquiries = [
    makeInquiry('pending_review', '2026-05-01T10:00:00.000Z'),
    makeInquiry('pending_review', '2026-05-02T10:00:00.000Z'),
    makeInquiry('in_progress', '2026-06-01T10:00:00.000Z'),
    makeInquiry('awaiting_customer', '2026-07-01T10:00:00.000Z'),
    makeInquiry('resolved', '2026-08-01T10:00:00.000Z'),
    makeInquiry('closed', '2026-09-01T10:00:00.000Z'),
    makeInquiry('closed', '2026-10-01T10:00:00.000Z'),
  ];

  assert.deepStrictEqual(countByStatus(inquiries), {
    pending_review: 2,
    in_progress: 1,
    awaiting_customer: 1,
    resolved: 1,
    closed: 2,
  });
  assert.strictEqual(totalInquiries(inquiries), 7);
  assert.deepStrictEqual(countByStatus([]), {
    pending_review: 0,
    in_progress: 0,
    awaiting_customer: 0,
    resolved: 0,
    closed: 0,
  });
  assert.strictEqual(totalInquiries([]), 0);
});

test('statusDistribution keeps canonical order with safe percentages', () => {
  const inquiries = [
    makeInquiry('closed', '2026-09-01T10:00:00.000Z'),
    makeInquiry('pending_review', '2026-05-01T10:00:00.000Z'),
    makeInquiry('pending_review', '2026-05-02T10:00:00.000Z'),
    makeInquiry('in_progress', '2026-06-01T10:00:00.000Z'),
    makeInquiry('awaiting_customer', '2026-07-01T10:00:00.000Z'),
    makeInquiry('resolved', '2026-08-01T10:00:00.000Z'),
    makeInquiry('closed', '2026-10-01T10:00:00.000Z'),
  ];

  const distribution = statusDistribution(inquiries);
  assert.deepStrictEqual(
    distribution.map((slice) => slice.status),
    ['pending_review', 'in_progress', 'awaiting_customer', 'resolved', 'closed'],
  );

  const pending = distribution.find((slice) => slice.status === 'pending_review');
  assert.ok(pending);
  assert.strictEqual(pending.count, 2);
  assert.strictEqual(pending.percent, 28.6); // 2/7 rounded to one decimal
  assert.strictEqual(pending.label, 'Pending review');

  // Empty input: no NaN, no division by zero.
  const empty = statusDistribution([]);
  assert.strictEqual(empty.length, 5);
  for (const slice of empty) {
    assert.strictEqual(slice.count, 0);
    assert.strictEqual(slice.percent, 0);
  }
});

test('monthlyInquiryStats only includes months present, ascending', () => {
  const inquiries = [
    makeInquiry('pending_review', '2026-12-01T10:00:00.000Z'),
    makeInquiry('in_progress', '2026-05-10T10:00:00.000Z'),
    makeInquiry('resolved', '2026-05-22T10:00:00.000Z'),
    makeInquiry('closed', '2026-11-15T10:00:00.000Z'),
  ];

  assert.deepStrictEqual(monthlyInquiryStats(inquiries), [
    { key: '2026-05', label: 'May 2026', count: 2 },
    { key: '2026-11', label: 'November 2026', count: 1 },
    { key: '2026-12', label: 'December 2026', count: 1 },
  ]);
  assert.deepStrictEqual(monthlyInquiryStats([]), []);
});

test('recentInquiries sorts by updatedAt desc, ties by submittedAt desc', () => {
  const older = makeInquiry('pending_review', '2026-05-01T00:00:00.000Z', {
    id: 'A',
    updatedAt: '2026-06-01T00:00:00.000Z',
  });
  const newest = makeInquiry('in_progress', '2026-05-02T00:00:00.000Z', {
    id: 'B',
    updatedAt: '2026-07-01T00:00:00.000Z',
  });
  const tiedButLater = makeInquiry('resolved', '2026-05-03T00:00:00.000Z', {
    id: 'C',
    updatedAt: '2026-06-01T00:00:00.000Z',
  });

  assert.deepStrictEqual(
    recentInquiries([older, newest, tiedButLater], 2).map((i) => i.id),
    ['B', 'C'],
  );
  assert.deepStrictEqual(recentInquiries([older, newest, tiedButLater], 0), []);
  assert.deepStrictEqual(recentInquiries([], 5), []);
});

test('recentActivity returns newest first, respecting the limit', () => {
  const activity = [
    makeActivity('ACT-1', '2026-01-03T00:00:00.000Z'),
    makeActivity('ACT-2', '2026-01-01T00:00:00.000Z'),
    makeActivity('ACT-3', '2026-01-02T00:00:00.000Z'),
  ];

  assert.deepStrictEqual(
    recentActivity(activity, 2).map((row) => row.id),
    ['ACT-1', 'ACT-3'],
  );
  assert.deepStrictEqual(recentActivity([], 3), []);
});
