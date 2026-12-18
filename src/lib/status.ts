import type { InquiryStatus } from '../types/models';

/**
 * Status system - THE only source of status ids, labels, colours and order
 * (ARCHITECTURE.md §4). Components must not hardcode any of this.
 */

export interface StatusMeta {
  value: InquiryStatus;
  label: string;
  /** CSS custom-property name carrying the status colour. */
  colorVar: string;
  description: string;
  order: number;
}

export const STATUS_META: Record<InquiryStatus, StatusMeta> = {
  pending_review: {
    value: 'pending_review',
    label: 'Pending review',
    colorVar: '--status-pending',
    description: 'New inquiry waiting for a first look.',
    order: 1,
  },
  in_progress: {
    value: 'in_progress',
    label: 'In progress',
    colorVar: '--status-progress',
    description: 'Actively being worked on.',
    order: 2,
  },
  awaiting_customer: {
    value: 'awaiting_customer',
    label: 'Awaiting customer',
    colorVar: '--status-awaiting',
    description: 'We replied and are waiting for the customer.',
    order: 3,
  },
  resolved: {
    value: 'resolved',
    label: 'Resolved',
    colorVar: '--status-resolved',
    description: 'Reached a positive outcome.',
    order: 4,
  },
  closed: {
    value: 'closed',
    label: 'Closed',
    colorVar: '--status-closed',
    description: 'Finished with no further action.',
    order: 5,
  },
};

/** Canonical order for filters, selects and transition menus. */
export const INQUIRY_STATUSES: readonly InquiryStatus[] = [
  'pending_review',
  'in_progress',
  'awaiting_customer',
  'resolved',
  'closed',
];

/** "All" plus the five statuses, in canonical order - for filter dropdowns. */
export const STATUS_FILTER_OPTIONS: readonly (InquiryStatus | 'all')[] = [
  'all',
  ...INQUIRY_STATUSES,
];

export function isInquiryStatus(value: unknown): value is InquiryStatus {
  return typeof value === 'string' && value in STATUS_META;
}

export function statusLabel(status: InquiryStatus): string {
  return STATUS_META[status].label;
}
