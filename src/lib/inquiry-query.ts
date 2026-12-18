import type { InquiryQuery } from '../types/inputs';
import type { Inquiry } from '../types/models';
import type { InquiryStatus } from '../types/models';

/**
 * Inquiry list helpers: URL <-> filter state, sort mapping and pagination
 * math - pure and shared between the list page and dashboard deep links
 * (e.g. /inquiries/?status=pending_review).
 */

export type SortKey = 'newest' | 'oldest' | 'updated' | 'name' | 'status';

export const SORT_OPTIONS: readonly { key: SortKey; label: string }[] = [
  { key: 'newest', label: 'Newest first' },
  { key: 'oldest', label: 'Oldest first' },
  { key: 'updated', label: 'Last updated' },
  { key: 'name', label: 'Name A-Z' },
  { key: 'status', label: 'Status (workflow order)' },
];

export const PAGE_SIZE = 8;

export interface InquiryListParams {
  search: string;
  status: InquiryStatus | 'all';
  projectType: string;
  sort: SortKey;
  page: number;
}

export const DEFAULT_LIST_PARAMS: InquiryListParams = {
  search: '',
  status: 'all',
  projectType: '',
  sort: 'newest',
  page: 1,
};

export function isSortKey(value: string | null): value is SortKey {
  return value !== null && SORT_OPTIONS.some((option) => option.key === value);
}

/** Reads filter state from a location.search string, validating each value. */
export function parseListParams(search: string): InquiryListParams {
  const params = new URLSearchParams(search);
  const status = params.get('status');
  const sort = params.get('sort');
  const page = Number.parseInt(params.get('page') ?? '1', 10);

  return {
    search: params.get('q') ?? '',
    status: status === 'all' || isInStatus(status) ? status : 'all',
    projectType: params.get('type') ?? '',
    sort: isSortKey(sort) ? sort : 'newest',
    page: Number.isFinite(page) && page >= 1 ? page : 1,
  };
}

function isInStatus(value: string | null): value is InquiryStatus {
  return (
    value === 'pending_review' ||
    value === 'in_progress' ||
    value === 'awaiting_customer' ||
    value === 'resolved' ||
    value === 'closed'
  );
}

/** Serialises state to a query string (only non-default values appear). */
export function buildListSearch(params: InquiryListParams): string {
  const query = new URLSearchParams();
  if (params.search !== '') query.set('q', params.search);
  if (params.status !== 'all') query.set('status', params.status);
  if (params.projectType !== '') query.set('type', params.projectType);
  if (params.sort !== 'newest') query.set('sort', params.sort);
  if (params.page > 1) query.set('page', String(params.page));
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

/** Sort key -> repository query (repo sorts by STATUS_META order for status). */
export function sortToQuery(sort: SortKey): Pick<InquiryQuery, 'sort' | 'order'> {
  switch (sort) {
    case 'oldest':
      return { sort: 'submittedAt', order: 'asc' };
    case 'updated':
      return { sort: 'updatedAt', order: 'desc' };
    case 'name':
      return { sort: 'fullName', order: 'asc' };
    case 'status':
      return { sort: 'status', order: 'asc' };
    case 'newest':
      return { sort: 'submittedAt', order: 'desc' };
  }
}

export interface PageSlice<T> {
  items: T[];
  totalPages: number;
  /** 1-based, clamped into range (a stale ?page=99 still renders). */
  page: number;
}

export function paginate<T>(items: readonly T[], page: number, pageSize = PAGE_SIZE): PageSlice<T> {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const clamped = Math.min(Math.max(page, 1), totalPages);
  const start = (clamped - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), totalPages, page: clamped };
}

/** Distinct project types in the data, alphabetical - for the filter select. */
export function projectTypes(inquiries: readonly Inquiry[]): string[] {
  return [...new Set(inquiries.map((inquiry) => inquiry.projectType))].sort((a, b) =>
    a.localeCompare(b),
  );
}
