import { STATUS_META } from '../../lib/status';
import type { InquiryStatus } from '../../types/models';
import { el } from './dom';

/**
 * Builds a status pill element from lib/status.ts tokens only - the same
 * markup the StatusBadge.astro component renders, for JS-built lists.
 */
export function statusPill(status: InquiryStatus, size: 'sm' | 'md' = 'md'): HTMLElement {
  const meta = STATUS_META[status];
  return el(
    'span',
    {
      class: `status-pill${size === 'sm' ? ' sm' : ''}`,
      style: `--pill-bg: var(${meta.colorVar}-soft); --pill-color: var(${meta.colorVar});`,
      title: meta.description,
    },
    [meta.label],
  );
}
