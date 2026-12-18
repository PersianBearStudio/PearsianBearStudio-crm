import type { ActivityLog, Inquiry, InquiryStatus } from '../types/models';
// `.ts` extension so Node's test runner can execute this module directly
// (type stripping); Vite/TS both accept it (allowImportingTsExtensions).
import { INQUIRY_STATUSES, STATUS_META } from './status.ts';

/**
 * Dashboard statistics - pure functions over repository records only
 * (ARCHITECTURE.md §8, brief 6B). Nothing here reads the DOM, storage or
 * hardcodes counts: every number derives from the arrays passed in, so the
 * page can never drift from the data. Unit-tested in dashboard-stats.test.ts.
 */

export type StatusCounts = Record<InquiryStatus, number>;

export function countByStatus(inquiries: readonly Inquiry[]): StatusCounts {
  const counts: StatusCounts = {
    pending_review: 0,
    in_progress: 0,
    awaiting_customer: 0,
    resolved: 0,
    closed: 0,
  };
  for (const inquiry of inquiries) {
    counts[inquiry.status] += 1;
  }
  return counts;
}

export function totalInquiries(inquiries: readonly Inquiry[]): number {
  return inquiries.length;
}

export interface DistributionSlice {
  status: InquiryStatus;
  label: string;
  count: number;
  /** 0-100, one decimal place; 0 when there are no inquiries. */
  percent: number;
}

/** Status distribution in canonical workflow order, safe for empty input. */
export function statusDistribution(inquiries: readonly Inquiry[]): DistributionSlice[] {
  const counts = countByStatus(inquiries);
  const total = inquiries.length;
  return INQUIRY_STATUSES.map((status) => {
    const count = counts[status];
    return {
      status,
      label: STATUS_META[status].label,
      count,
      percent: total === 0 ? 0 : Math.round((count / total) * 1000) / 10,
    };
  });
}

export interface MonthlyStat {
  /** 'YYYY-MM' - stable sort key. */
  key: string;
  /** 'May 2026' - display label. */
  label: string;
  count: number;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * Monthly inquiry counts for the months PRESENT in the data (no hardcoded
 * month list), ascending. Counts by submittedAt.
 */
export function monthlyInquiryStats(inquiries: readonly Inquiry[]): MonthlyStat[] {
  const byMonth = new Map<string, number>();
  for (const inquiry of inquiries) {
    const key = inquiry.submittedAt.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(key)) continue;
    byMonth.set(key, (byMonth.get(key) ?? 0) + 1);
  }

  return [...byMonth.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, count]) => {
      const year = key.slice(0, 4);
      const monthIndex = Number.parseInt(key.slice(5, 7), 10) - 1;
      const monthName = MONTH_NAMES[monthIndex] ?? key;
      return { key, label: `${monthName} ${year}`, count };
    });
}

/** Most recently updated inquiries (ties broken by submission date). */
export function recentInquiries(
  inquiries: readonly Inquiry[],
  limit: number,
): Inquiry[] {
  return [...inquiries]
    .sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
      if (a.submittedAt !== b.submittedAt) return a.submittedAt < b.submittedAt ? 1 : -1;
      return 0;
    })
    .slice(0, Math.max(0, limit));
}

/** Newest activity rows first (safe regardless of repository order). */
export function recentActivity(
  activity: readonly ActivityLog[],
  limit: number,
): ActivityLog[] {
  return [...activity]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, Math.max(0, limit));
}
