import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  issueSummary,
  validateCommunication,
  validateCustomer,
  validateInquiry,
  validateTemplate,
  validateTemplateCreate,
} from './record-validation.ts';

/**
 * Unit tests for the shared record-validation rules (review N3). Run with:
 *   npm test   (node --test, Node >= 22.18 strips types natively)
 *
 * `undefined` means "field not provided" (an update patch), so partial
 * updates only validate the fields they carry - that behaviour is part of
 * the contract used by both the forms and the repository boundary.
 */

function fields(issues: { field: string }[]): string[] {
  return issues.map((issue) => issue.field).sort();
}

const validInquiry = {
  fullName: 'Sara Ahmadi',
  email: 'sara.ahmadi@novinlab.io',
  companyName: 'Novin Lab',
  projectType: 'Website redesign',
  projectDescription: 'A full redesign of the marketing site.',
  targetAudience: 'B2B buyers in fintech',
  currentWebsiteUrl: 'https://novinlab.io',
  customerProblem: 'The current site converts poorly.',
  expectedTimeline: '8 weeks',
  budget: 'EUR 12,000',
  additionalDetails: null,
};

test('validateInquiry accepts a complete valid record', () => {
  assert.deepStrictEqual(validateInquiry(validInquiry), []);
});

test('validateInquiry reports each missing required field', () => {
  const issues = validateInquiry({
    ...validInquiry,
    fullName: '   ',
    email: '',
    projectType: '',
    budget: '   ',
  });
  assert.deepStrictEqual(fields(issues), ['budget', 'email', 'fullName', 'projectType']);
  assert.ok(issues.every((issue) => issue.message.trim() !== ''));
});

test('validateInquiry rejects malformed emails and non-http(s) URLs', () => {
  assert.deepStrictEqual(
    fields(validateInquiry({ ...validInquiry, email: 'not-an-email' })),
    ['email'],
  );
  assert.deepStrictEqual(
    fields(validateInquiry({ ...validInquiry, email: 'a b@example.com' })),
    ['email'],
  );
  assert.deepStrictEqual(
    fields(validateInquiry({ ...validInquiry, currentWebsiteUrl: 'ftp://example.com' })),
    ['currentWebsiteUrl'],
  );
  assert.deepStrictEqual(
    fields(validateInquiry({ ...validInquiry, currentWebsiteUrl: 'example.com' })),
    ['currentWebsiteUrl'],
  );
  // Empty URL is allowed (optional field).
  assert.deepStrictEqual(
    validateInquiry({ ...validInquiry, currentWebsiteUrl: '' }),
    [],
  );
});

test('validateInquiry only checks the fields present in a patch', () => {
  assert.deepStrictEqual(validateInquiry({ email: 'someone@example.com' }), []);
  assert.deepStrictEqual(
    fields(validateInquiry({ email: 'bad' })),
    ['email'],
  );
  // A fully absent patch is a no-op.
  assert.deepStrictEqual(validateInquiry({}), []);
});

test('validateCustomer applies name, email and optional website rules', () => {
  assert.deepStrictEqual(
    validateCustomer({
      fullName: 'Omid Farahi',
      email: 'omid@example.com',
      website: 'https://farahi.co',
    }),
    [],
  );
  assert.deepStrictEqual(
    fields(
      validateCustomer({ fullName: '', email: 'nope', website: 'javascript:alert(1)' }),
    ),
    ['email', 'fullName', 'website'],
  );
  assert.deepStrictEqual(
    validateCustomer({ fullName: 'Omid', email: 'omid@example.com', website: null }),
    [],
  );
});

test('validateTemplateCreate requires name, subject, body and a valid category', () => {
  assert.deepStrictEqual(
    validateTemplateCreate({
      name: 'Kickoff',
      category: 'inquiry',
      subject: 'Hello {{customer_name}}',
      body: 'Body text',
    }),
    [],
  );
  const issues = validateTemplateCreate({
    name: '',
    category: 'party' as never,
    subject: '',
    body: '',
  });
  assert.deepStrictEqual(fields(issues), ['body', 'category', 'name', 'subject']);
});

test('validateTemplate skips absent fields and still checks a provided category', () => {
  assert.deepStrictEqual(validateTemplate({}), []);
  assert.deepStrictEqual(
    fields(validateTemplate({ category: 'nope' as never })),
    ['category'],
  );
  assert.deepStrictEqual(validateTemplate({ subject: 'Updated subject' }), []);
});

test('validateCommunication requires a real recipient, subject and body', () => {
  assert.deepStrictEqual(
    validateCommunication({
      recipientEmail: 'sara@example.com',
      subject: 'Your proposal',
      body: 'Hello there,\n\nDetails follow.',
    }),
    [],
  );
  assert.deepStrictEqual(
    fields(
      validateCommunication({ recipientEmail: 'x', subject: '', body: '   ' }),
    ),
    ['body', 'recipientEmail', 'subject'],
  );
});

test('issueSummary joins messages into one readable line', () => {
  const issues = validateInquiry({ ...validInquiry, fullName: '', email: '' });
  const summary = issueSummary(issues);
  assert.ok(summary.includes('Full name is required.'));
  assert.ok(summary.includes('Email is required.'));
  assert.strictEqual(issueSummary([]), '');
});
