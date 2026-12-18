import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOMER_PAGE_SIZE,
  buildCustomerSearch,
  filterCustomers,
  inquiryCountByCustomer,
  parseCustomerParams,
  sortCustomers,
} from './customer-query.ts';
import type { Customer, Inquiry, InquiryStatus } from '../types/models.ts';

/**
 * Unit tests for the customer list filtering + sorting helpers. Run with:
 *   npm test   (node --test, Node >= 22.18 strips types natively)
 */

function makeCustomer(
  id: string,
  fullName: string,
  overrides: Partial<Customer> = {},
): Customer {
  return {
    id,
    fullName,
    email: `${id.toLowerCase()}@example.com`,
    phone: null,
    companyName: null,
    website: null,
    location: null,
    notes: '',
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeInquiry(id: string, customerId: string | null, status: InquiryStatus = 'pending_review'): Inquiry {
  return {
    id,
    fullName: `Person ${id}`,
    email: `${id.toLowerCase()}@example.com`,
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
    submittedAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    customerId,
  };
}

const customers: Customer[] = [
  makeCustomer('CUS-001', 'Sara Ahmadi', {
    email: 'sara@novinlab.io',
    companyName: 'Novin Lab',
    location: 'Tehran',
    createdAt: '2026-03-01T10:00:00.000Z',
  }),
  makeCustomer('CUS-002', 'Omid Farahi', {
    email: 'omid@farahi.co',
    companyName: 'Farahi Co',
    createdAt: '2026-05-01T10:00:00.000Z',
  }),
  makeCustomer('CUS-003', 'Anna Kowalska', {
    email: 'anna@warsaw.design',
    location: 'Warsaw',
    createdAt: '2026-01-01T10:00:00.000Z',
  }),
];

test('filterCustomers matches name, email, company, location and id', () => {
  assert.strictEqual(filterCustomers(customers, 'sara').length, 1);
  assert.strictEqual(filterCustomers(customers, 'NOVIN').length, 1); // company, case-insensitive
  assert.strictEqual(filterCustomers(customers, 'warsaw').length, 1); // location
  assert.strictEqual(filterCustomers(customers, 'cus-002').length, 1); // id
  assert.strictEqual(filterCustomers(customers, 'farahi.co').length, 1); // email
  assert.strictEqual(filterCustomers(customers, 'nobody-matches').length, 0);
});

test('filterCustomers with a blank search returns a copy of everything', () => {
  const all = filterCustomers(customers, '   ');
  assert.strictEqual(all.length, customers.length);
  assert.notStrictEqual(all, customers); // a copy, never the original array
  assert.deepStrictEqual(all, customers);
});

test('sortCustomers orders by name ascending and descending', () => {
  const asc = sortCustomers(customers, 'name', new Map());
  assert.deepStrictEqual(
    asc.map((customer) => customer.fullName),
    ['Anna Kowalska', 'Omid Farahi', 'Sara Ahmadi'],
  );

  const desc = sortCustomers(customers, 'name_desc', new Map());
  assert.deepStrictEqual(
    desc.map((customer) => customer.fullName),
    ['Sara Ahmadi', 'Omid Farahi', 'Anna Kowalska'],
  );

  // Sorting never mutates the input array.
  assert.strictEqual(customers[0]?.fullName, 'Sara Ahmadi');
});

test('sortCustomers newest-first uses createdAt descending', () => {
  const newest = sortCustomers(customers, 'newest', new Map());
  assert.deepStrictEqual(
    newest.map((customer) => customer.id),
    ['CUS-002', 'CUS-001', 'CUS-003'],
  );
});

test('sortCustomers most-inquiries sorts by count, then name as tiebreak', () => {
  const counts = new Map([
    ['CUS-001', 3],
    ['CUS-002', 1],
    // CUS-003 missing -> treated as 0
  ]);
  const sorted = sortCustomers(customers, 'inquiries', counts);
  assert.deepStrictEqual(
    sorted.map((customer) => customer.id),
    ['CUS-001', 'CUS-002', 'CUS-003'],
  );

  // Equal counts fall back to alphabetical order.
  const tied = sortCustomers(customers, 'inquiries', new Map());
  assert.deepStrictEqual(
    tied.map((customer) => customer.fullName),
    ['Anna Kowalska', 'Omid Farahi', 'Sara Ahmadi'],
  );
});

test('inquiryCountByCustomer counts linked inquiries and skips unlinked ones', () => {
  const inquiries = [
    makeInquiry('INQ-001', 'CUS-001'),
    makeInquiry('INQ-002', 'CUS-001'),
    makeInquiry('INQ-003', 'CUS-001'),
    makeInquiry('INQ-004', 'CUS-002'),
    makeInquiry('INQ-005', null),
  ];
  const counts = inquiryCountByCustomer(inquiries);
  assert.strictEqual(counts.get('CUS-001'), 3);
  assert.strictEqual(counts.get('CUS-002'), 1);
  assert.strictEqual(counts.has('CUS-003'), false);
  assert.strictEqual(inquiryCountByCustomer([]).size, 0);
});

test('parseCustomerParams defaults and validation mirror the inquiry list', () => {
  assert.deepStrictEqual(parseCustomerParams(''), { search: '', sort: 'name', page: 1 });
  const parsed = parseCustomerParams('?q=omid&sort=inquiries&page=2');
  assert.deepStrictEqual(parsed, { search: 'omid', sort: 'inquiries', page: 2 });

  const junk = parseCustomerParams('?sort=chaos&page=0');
  assert.strictEqual(junk.sort, 'name');
  assert.strictEqual(junk.page, 1);
});

test('buildCustomerSearch omits defaults and round-trips through parse', () => {
  assert.strictEqual(buildCustomerSearch(parseCustomerParams('')), '');

  const params = { search: 'sara', sort: 'newest' as const, page: 3 };
  const search = buildCustomerSearch(params);
  assert.ok(search.startsWith('?'));
  assert.deepStrictEqual(parseCustomerParams(search), params);
});

test('CUSTOMER_PAGE_SIZE matches the shared list size', () => {
  assert.strictEqual(CUSTOMER_PAGE_SIZE, 8);
});
