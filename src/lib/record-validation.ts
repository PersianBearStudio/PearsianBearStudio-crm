import type {
  CreateCustomerInput,
  CreateInquiryInput,
  CreateTemplateInput,
  UpdateTemplateInput,
} from '../types/inputs';
import { isValidEmail, isValidUrl } from './validate.ts';
import { TEMPLATE_CATEGORIES } from './templates.ts';

/**
 * Record validation rules shared by the UI forms AND the Worker's
 * handler boundary (review N3): the handlers run these before persisting,
 * so skipping client-side validation can never store a bad record, and the
 * same pure functions are available to any other caller.
 *
 * Pure module: no DOM, no storage, no repository imports - unit tested in
 * `record-validation.test.ts`. `undefined` means "field not provided" (an
 * update patch), so partial updates only validate the fields they carry.
 *
 * The email/URL primitives live in `lib/validate.ts` and are re-used here
 * (imported with an explicit `.ts` extension so `node --test` can load this
 * chain without a bundler - same pattern as dashboard-stats.ts).
 */

export interface ValidationIssue {
  /** Form control name (matches Field.astro `name` / `[name]` in the DOM). */
  field: string;
  message: string;
}

const TEMPLATE_CATEGORIES_LIST: readonly string[] = TEMPLATE_CATEGORIES;

/** Required non-empty text; skipped when the field is absent from a patch. */
export function requiredIssue(
  value: string | null | undefined,
  field: string,
  label: string,
): ValidationIssue | null {
  if (value === undefined) return null;
  if (value === null || value.trim() === '') return { field, message: `${label} is required.` };
  return null;
}

/** Required, well-formed email address (also used by compose "To"). */
export function emailIssue(
  value: string | null | undefined,
  field = 'email',
): ValidationIssue | null {
  if (value === undefined) return null;
  if (value === null || value.trim() === '') return { field, message: 'Email is required.' };
  if (!isValidEmail(value)) return { field, message: 'Enter a valid email address.' };
  return null;
}

/** Optional URL: empty is fine, anything else must be http(s). */
export function urlIssue(
  value: string | null | undefined,
  field: string,
): ValidationIssue | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  if (!isValidUrl(value)) {
    return { field, message: 'Enter a full URL starting with http:// or https://.' };
  }
  return null;
}

function collect(...issues: (ValidationIssue | null)[]): ValidationIssue[] {
  return issues.filter((issue): issue is ValidationIssue => issue !== null);
}

function categoryIssue(value: unknown): ValidationIssue | null {
  if (typeof value !== 'string' || !TEMPLATE_CATEGORIES_LIST.includes(value)) {
    return { field: 'category', message: 'Choose a valid category.' };
  }
  return null;
}

/** Inquiry create/update rules (contact, project fields, optional URL). */
export function validateInquiry(input: Partial<CreateInquiryInput>): ValidationIssue[] {
  return collect(
    requiredIssue(input.fullName, 'fullName', 'Full name'),
    emailIssue(input.email),
    requiredIssue(input.projectType, 'projectType', 'Project type'),
    requiredIssue(input.projectDescription, 'projectDescription', 'Project description'),
    requiredIssue(input.targetAudience, 'targetAudience', 'Target audience'),
    requiredIssue(input.customerProblem, 'customerProblem', 'Customer problem'),
    requiredIssue(input.expectedTimeline, 'expectedTimeline', 'Timeline'),
    requiredIssue(input.budget, 'budget', 'Budget'),
    urlIssue(input.currentWebsiteUrl, 'currentWebsiteUrl'),
  );
}

/** Customer create/update rules (name, email, optional website URL). */
export function validateCustomer(input: Partial<CreateCustomerInput>): ValidationIssue[] {
  return collect(
    requiredIssue(input.fullName, 'fullName', 'Full name'),
    emailIssue(input.email),
    urlIssue(input.website, 'website'),
  );
}

/** Template update rules; category is only checked when provided. */
export function validateTemplate(input: Partial<UpdateTemplateInput>): ValidationIssue[] {
  return collect(
    requiredIssue(input.name, 'name', 'Template name'),
    requiredIssue(input.subject, 'subject', 'Subject'),
    requiredIssue(input.body, 'body', 'Message body'),
    input.category === undefined ? null : categoryIssue(input.category),
  );
}

/** Template create rules: everything, including the category, is required. */
export function validateTemplateCreate(input: CreateTemplateInput): ValidationIssue[] {
  // validateTemplate already checks a provided category; only an absent
  // one needs the extra issue here.
  return collect(
    ...validateTemplate(input),
    input.category === undefined ? categoryIssue(undefined) : null,
  );
}

/** Communication create rules (recipient, subject and body are required). */
export function validateCommunication(input: {
  recipientEmail: string;
  subject: string;
  body: string;
}): ValidationIssue[] {
  return collect(
    emailIssue(input.recipientEmail, 'recipientEmail'),
    requiredIssue(input.subject, 'subject', 'Subject'),
    requiredIssue(input.body, 'body', 'Message body'),
  );
}

/** One-line message for `new CrmError('validation', issueSummary(issues))`. */
export function issueSummary(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => issue.message).join(' ');
}
