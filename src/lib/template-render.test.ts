import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLACEHOLDER_NAMES,
  SAMPLE_VALUES,
  missingPlaceholders,
  placeholdersIn,
  renderTemplate,
  valuesFromInquiry,
} from './template-render.ts';
import type { Inquiry } from '../types/models.ts';

/**
 * Unit tests for the placeholder renderer (brief 6E). Run with:
 *   npm test   (node --test, Node >= 22.18 strips types natively)
 *
 * The contract: resolvable tokens are replaced, everything else stays
 * visible verbatim, and the output is plain text (never HTML).
 */

test('renderTemplate replaces every resolvable placeholder', () => {
  const text =
    'Hello {{customer_name}}, contact {{customer_email}} about {{project_type}} ({{inquiry_id}}) for {{company_name}}.';
  const result = renderTemplate(text, {
    customer_name: 'Sara Ahmadi',
    customer_email: 'sara@example.com',
    project_type: 'website redesign',
    inquiry_id: 'INQ-2026-0004',
    company_name: 'Novin Lab',
  });
  assert.strictEqual(
    result,
    'Hello Sara Ahmadi, contact sara@example.com about website redesign (INQ-2026-0004) for Novin Lab.',
  );
});

test('missing and empty values keep the token visible (never "Hello ,")', () => {
  const text = 'Hello {{customer_name}} / {{company_name}}!';
  const result = renderTemplate(text, { customer_name: 'Sara', company_name: '' });
  assert.strictEqual(result, 'Hello Sara / {{company_name}}!');

  const allMissing = renderTemplate(text, {});
  assert.strictEqual(allMissing, text);
});

test('unknown placeholders are never deleted', () => {
  const text = 'Value: {{unknown_thing}} and {{ customer_name }} (spaces allowed)';
  const result = renderTemplate(text, { customer_name: 'Sara' });
  assert.strictEqual(result, 'Value: {{unknown_thing}} and Sara (spaces allowed)');
});

test('plain text stays plain: values are inserted verbatim, never interpreted', () => {
  const body = 'Signature:\n{{company_name}}';
  const result = renderTemplate(body, { company_name: '<b>bold</b> & "quoted"' });
  assert.strictEqual(result, 'Signature:\n<b>bold</b> & "quoted"');
  // No tags are added or removed by the renderer itself - callers render
  // the result with textContent / pre-wrap, so this stays literal text.
  assert.ok(!result.includes('<script'));
});

test('empty input returns empty output', () => {
  assert.strictEqual(renderTemplate('', { customer_name: 'x' }), '');
  assert.deepStrictEqual(missingPlaceholders('', {}), []);
  assert.deepStrictEqual(placeholdersIn(''), []);
});

test('missingPlaceholders lists unknown + unfilled tokens once, in order', () => {
  const text = '{{customer_name}} {{nope}} {{company_name}} {{nope}} {{also_missing}}';
  const missing = missingPlaceholders(text, { customer_name: 'Sara' });
  assert.deepStrictEqual(missing, ['nope', 'company_name', 'also_missing']);

  // A filled placeholder is not reported.
  assert.deepStrictEqual(missingPlaceholders('{{inquiry_id}}', { inquiry_id: 'X' }), []);
});

test('placeholdersIn returns every distinct token in appearance order', () => {
  const text = '{{b}} {{a}} {{b}} {{c}}';
  assert.deepStrictEqual(placeholdersIn(text), ['b', 'a', 'c']);
});

test('valuesFromInquiry maps the record fields the templates use', () => {
  const inquiry = {
    id: 'INQ-2026-0009',
    fullName: 'Omid Farahi',
    email: 'omid@example.com',
    projectType: 'Brand identity',
    companyName: 'Farahi Co',
  } as Inquiry;

  assert.deepStrictEqual(valuesFromInquiry(inquiry), {
    customer_name: 'Omid Farahi',
    customer_email: 'omid@example.com',
    project_type: 'Brand identity',
    inquiry_id: 'INQ-2026-0009',
    company_name: 'Farahi Co',
  });

  // A null company name must not resolve the placeholder.
  const withoutCompany = { ...inquiry, companyName: null } as Inquiry;
  const values = valuesFromInquiry(withoutCompany);
  assert.strictEqual(values.company_name, null);
  assert.strictEqual(
    renderTemplate('for {{company_name}}', values),
    'for {{company_name}}',
  );
});

test('sample values cover exactly the supported placeholder names', () => {
  assert.deepStrictEqual(
    [...PLACEHOLDER_NAMES].sort(),
    Object.keys(SAMPLE_VALUES).sort(),
  );
  for (const name of PLACEHOLDER_NAMES) {
    const value = SAMPLE_VALUES[name];
    assert.ok(typeof value === 'string' && value.trim() !== '', `${name} has a sample value`);
  }
});
