import { clear, el } from './dom';

/**
 * Reusable pagination controls (buttons, not links: the list page owns its
 * state in the URL and re-renders in place). Renders nothing for a single
 * page. Uses aria-current on the active page.
 */

export interface PaginationOptions {
  /** 1-based current page. */
  page: number;
  totalPages: number;
  label: string;
  onPageChange: (page: number) => void;
}

export function renderPagination(container: HTMLElement, options: PaginationOptions): void {
  clear(container);
  const { page, totalPages, label, onPageChange } = options;

  if (totalPages <= 1) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const go = (target: number): void => {
    const next = Math.min(Math.max(target, 1), totalPages);
    if (next !== page) onPageChange(next);
  };

  const prev = el('button', { class: 'btn page-btn', type: 'button', 'aria-label': `Previous page of ${label}` }, ['‹']);
  prev.disabled = page <= 1;
  prev.addEventListener('click', () => go(page - 1));
  container.appendChild(prev);

  const pages = pageWindow(page, totalPages);
  for (const p of pages) {
    if (p === 'gap') {
      container.appendChild(el('span', { class: 'page-gap', 'aria-hidden': 'true' }, ['…']));
      continue;
    }
    const btn = el(
      'button',
      {
        class: `btn page-btn${p === page ? ' current' : ''}`,
        type: 'button',
        'aria-label': `Page ${p} of ${label}`,
        'aria-current': p === page ? 'page' : undefined,
      },
      [String(p)],
    );
    btn.addEventListener('click', () => go(p));
    container.appendChild(btn);
  }

  const next = el('button', { class: 'btn page-btn', type: 'button', 'aria-label': `Next page of ${label}` }, ['›']);
  next.disabled = page >= totalPages;
  next.addEventListener('click', () => go(page + 1));
  container.appendChild(next);
}

/** First, last, current +/- 1, with gap markers. */
function pageWindow(page: number, totalPages: number): (number | 'gap')[] {
  const wanted = new Set<number>([1, totalPages, page - 1, page, page + 1]);
  const pages = [...wanted].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  let previous = 0;
  for (const p of pages) {
    if (previous !== 0 && p - previous > 1) out.push('gap');
    out.push(p);
    previous = p;
  }
  return out;
}
