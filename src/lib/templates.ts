import type { TemplateCategory } from '../types/models';

/**
 * Template category vocabulary - THE only source of category ids and
 * labels (same rule as lib/status.ts for inquiry statuses). Used by the
 * repository validation, the Emails toolbar filter and the editor form.
 */

export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  'inquiry',
  'proposal',
  'follow_up',
  'outcome',
  'general',
];

export const TEMPLATE_CATEGORY_LABELS: Record<TemplateCategory, string> = {
  inquiry: 'Inquiry',
  proposal: 'Proposal',
  follow_up: 'Follow-up',
  outcome: 'Outcome',
  general: 'General',
};
