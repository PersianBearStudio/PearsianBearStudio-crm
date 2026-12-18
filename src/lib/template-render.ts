import type { Inquiry } from '../types/models';

/**
 * Placeholder rendering for email templates (brief 6E, ARCHITECTURE.md §11).
 *
 * Pure and DOM-free - unit tested in `template-render.test.ts`.
 *
 * Rules (kept deliberately conservative for a record-only mail pipeline):
 * - `{{name}}` tokens are replaced ONLY when the value is a non-empty
 *   string. A missing value or an unknown token stays visible in the
 *   output so nobody ever sends "Hello ," or silently loses text; the
 *   preview lists everything that did not resolve.
 * - Unknown tokens are never deleted: authors see exactly what the
 *   renderer does not understand (only the five placeholders below are
 *   supported).
 * - Output is plain text. Callers render it with `textContent` /
 *   `white-space: pre-wrap` - never as HTML.
 */

export const PLACEHOLDER_NAMES = [
  'customer_name',
  'customer_email',
  'project_type',
  'inquiry_id',
  'company_name',
] as const;

export type PlaceholderName = (typeof PLACEHOLDER_NAMES)[number];

/** Human descriptions shown next to the placeholder chips in the editor. */
export const PLACEHOLDER_DESCRIPTIONS: Record<PlaceholderName, string> = {
  customer_name: 'Full name of the contact',
  customer_email: 'Email address of the contact',
  project_type: 'Project type of the inquiry',
  inquiry_id: 'Inquiry id, e.g. INQ-2026-0004',
  company_name: 'Company name, when the inquiry has one',
};

export interface TemplateValues {
  customer_name?: string | null;
  customer_email?: string | null;
  project_type?: string | null;
  inquiry_id?: string | null;
  company_name?: string | null;
  /** Anything else a template author wrote: always left unresolved. */
  [key: string]: string | null | undefined;
}

/** Matches `{{token}}` with optional inner spaces ({{ name }} works too). */
const PLACEHOLDER_PATTERN = /\{\{\s*([a-z_]+)\s*\}\}/g;

function isRenderable(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Replaces every resolvable placeholder; leaves the rest untouched. */
export function renderTemplate(text: string, values: TemplateValues): string {
  if (typeof text !== 'string' || text === '') return text;
  return text.replace(PLACEHOLDER_PATTERN, (token, key: string) => {
    const value = values[key];
    return isRenderable(value) ? value : token;
  });
}

/**
 * Tokens the renderer could not fill in: unknown names plus names whose
 * value is missing/empty. In the order they appear in the text.
 */
export function missingPlaceholders(text: string, values: TemplateValues): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const key = match[1];
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    if (!isRenderable(values[key])) missing.push(key);
  }
  return missing;
}

/** Every distinct placeholder token in a text, in order of appearance. */
export function placeholdersIn(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const key = match[1];
    if (key !== undefined && !seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
  }
  return found;
}

/** Values for a real inquiry record (null company stays unresolved). */
export function valuesFromInquiry(inquiry: Inquiry): TemplateValues {
  return {
    customer_name: inquiry.fullName,
    customer_email: inquiry.email,
    project_type: inquiry.projectType,
    inquiry_id: inquiry.id,
    company_name: inquiry.companyName,
  };
}

/** Values used when no inquiry is chosen in the preview. */
export const SAMPLE_VALUES: TemplateValues = {
  customer_name: 'Sara Ahmadi',
  customer_email: 'sara.ahmadi@novinlab.io',
  project_type: 'website redesign',
  inquiry_id: 'INQ-2026-0001',
  company_name: 'Novin Lab',
};
