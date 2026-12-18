import type { Customer, Inquiry } from '../types/models';

/**
 * Customer list helpers: search/sort/pagination state for /customers/
 * (pure - the page owns URL sync, this owns the logic).
 */

export type CustomerSortKey = 'name' | 'name_desc' | 'newest' | 'inquiries';

export const CUSTOMER_SORT_OPTIONS: readonly { key: CustomerSortKey; label: string }[] = [
  { key: 'name', label: 'Name A-Z' },
  { key: 'name_desc', label: 'Name Z-A' },
  { key: 'newest', label: 'Newest first' },
  { key: 'inquiries', label: 'Most inquiries' },
];

export interface CustomerListParams {
  search: string;
  sort: CustomerSortKey;
  page: number;
}

export const CUSTOMER_PAGE_SIZE = 8;

export function isCustomerSortKey(value: string | null): value is CustomerSortKey {
  return value !== null && CUSTOMER_SORT_OPTIONS.some((option) => option.key === value);
}

export function parseCustomerParams(search: string): CustomerListParams {
  const params = new URLSearchParams(search);
  const sort = params.get('sort');
  const page = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    search: params.get('q') ?? '',
    sort: isCustomerSortKey(sort) ? sort : 'name',
    page: Number.isFinite(page) && page >= 1 ? page : 1,
  };
}

export function buildCustomerSearch(params: CustomerListParams): string {
  const query = new URLSearchParams();
  if (params.search !== '') query.set('q', params.search);
  if (params.sort !== 'name') query.set('sort', params.sort);
  if (params.page > 1) query.set('page', String(params.page));
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

/** Search across name, email, company and id (case-insensitive). */
export function filterCustomers(
  customers: readonly Customer[],
  search: string,
): Customer[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') return [...customers];
  return customers.filter((customer) =>
    [customer.fullName, customer.email, customer.companyName ?? '', customer.location ?? '', customer.id]
      .join(' ')
      .toLowerCase()
      .includes(needle),
  );
}

/** Sorts a copy; `inquiryCounts` drives the 'Most inquiries' option. */
export function sortCustomers(
  customers: readonly Customer[],
  sort: CustomerSortKey,
  inquiryCounts: ReadonlyMap<string, number>,
): Customer[] {
  const items = [...customers];
  const byName = (a: Customer, b: Customer): number => a.fullName.localeCompare(b.fullName);
  switch (sort) {
    case 'name':
      return items.sort(byName);
    case 'name_desc':
      return items.sort((a, b) => byName(b, a));
    case 'newest':
      return items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    case 'inquiries':
      return items.sort((a, b) => {
        const countDiff =
          (inquiryCounts.get(b.id) ?? 0) - (inquiryCounts.get(a.id) ?? 0);
        return countDiff !== 0 ? countDiff : byName(a, b);
      });
  }
}

/** Number of inquiries linked to each customer. */
export function inquiryCountByCustomer(inquiries: readonly Inquiry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const inquiry of inquiries) {
    if (inquiry.customerId === null) continue;
    counts.set(inquiry.customerId, (counts.get(inquiry.customerId) ?? 0) + 1);
  }
  return counts;
}
