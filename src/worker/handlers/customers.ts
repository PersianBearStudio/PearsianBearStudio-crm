/**
 * Customer resources (INTEGRATION_ARCHITECTURE.md §5).
 *
 *   GET/POST   /api/customers
 *   GET/PATCH  /api/customers/:id
 *
 * Customer contact fields stay read-only in the UI, so the PATCH only
 * ever carries the columns the form actually edits plus the ones the
 * repository contract allows.
 */

import type { WorkerConfig } from '../env.ts';
import type { ResolvedSession } from '../auth.ts';
import type { Customer } from '../../types/models.ts';
import type { CreateCustomerInput, UpdateCustomerInput } from '../../types/inputs.ts';
import { validateCustomer } from '../../lib/record-validation.ts';
import { mapCustomer, type CustomerRow } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import { readJsonObject } from '../http.ts';
import {
  encodeFilter,
  firstRow,
  idFromPath,
  notFound,
  ok,
  recordActivity,
  requireSession,
  respond,
  restFailure,
  validationError,
  type LoadResult,
  type ResourceDeps,
} from './shared.ts';

const PREFIX = '/api/customers';

const PATCH_COLUMNS = {
  fullName: 'full_name',
  email: 'email',
  phone: 'phone',
  companyName: 'company_name',
  website: 'website',
  location: 'location',
  notes: 'notes',
} as const satisfies Record<string, string>;

type PatchKey = keyof typeof PATCH_COLUMNS & keyof UpdateCustomerInput & keyof Customer;
const PATCH_KEYS = Object.keys(PATCH_COLUMNS) as PatchKey[];

export async function handleCustomers(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<Response> {
  const gate = await requireSession(request, config, deps);
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const id = idFromPath(url.pathname, `${PREFIX}/`);

  if (id === null) {
    if (method === 'GET') return respond(session, await listCustomers(config, session, deps));
    if (method === 'POST') return respond(session, await createCustomer(request, config, session, deps));
    return notFound('This endpoint');
  }

  if (method === 'GET') return respond(session, await getCustomer(id, config, session, deps));
  if (method === 'PATCH') return respond(session, await patchCustomer(request, id, config, session, deps));
  return notFound('This endpoint');
}

async function listCustomers(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const result = await restRequest<CustomerRow[]>(
    config,
    session.accessToken,
    'customers?order=created_at.desc,id.asc',
    {},
    deps,
  );
  if (!result.ok) return restFailure(result.status, 'Customer');
  return ok((result.data ?? []).map((row) => mapCustomer(row)));
}

async function loadCustomer(
  config: WorkerConfig,
  accessToken: string,
  id: string,
  deps: ResourceDeps,
): Promise<LoadResult<Customer>> {
  const result = await restRequest<CustomerRow[]>(
    config,
    accessToken,
    `customers?id=eq.${encodeFilter(id)}&limit=1`,
    {},
    deps,
  );
  if (!result.ok) return { ok: false, response: restFailure(result.status, 'Customer') };
  const row = firstRow(result.data);
  if (!row) return { ok: true, value: null };
  return { ok: true, value: mapCustomer(row) };
}

async function getCustomer(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadCustomer(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  if (loaded.value === null) return notFound('Customer');
  return ok(loaded.value);
}

async function createCustomer(
  request: Request,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;

  const input = read.body as unknown as CreateCustomerInput;
  const issues = validateCustomer(input);
  if (issues.length > 0) return validationError(issues);

  const row: Record<string, unknown> = {
    full_name: input.fullName.trim(),
    email: input.email.trim(),
    phone: input.phone ?? null,
    company_name: input.companyName ?? null,
    website: input.website ?? null,
    location: input.location ?? null,
    notes: input.notes ?? '',
  };

  const created = await restRequest<CustomerRow[]>(
    config,
    session.accessToken,
    'customers',
    { method: 'POST', body: row, extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  const createdRow = created.ok ? firstRow(created.data) : null;
  if (!createdRow) return restFailure(created.status, 'Customer');

  const customer = mapCustomer(createdRow);
  await recordActivity(config, session, deps, {
    type: 'customer_created',
    summary: `Customer created: ${customer.companyName ?? customer.fullName}.`,
    customerId: customer.id,
  });
  return ok(customer);
}

async function patchCustomer(
  request: Request,
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;
  const body = read.body;

  const loaded = await loadCustomer(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const current = loaded.value;
  if (current === null) return notFound('Customer');

  const fields: Partial<CreateCustomerInput> = {};
  for (const key of PATCH_KEYS) {
    if (body[key] !== undefined) (fields as Record<string, unknown>)[key] = body[key];
  }

  const issues = validateCustomer(fields);
  if (issues.length > 0) return validationError(issues);

  const changedKeys = PATCH_KEYS.filter(
    (key) => fields[key] !== undefined && fields[key] !== current[key],
  );
  if (changedKeys.length === 0) return ok(current);

  const patch: Record<string, unknown> = {};
  for (const key of changedKeys) patch[PATCH_COLUMNS[key]] = fields[key];

  const updated = await restRequest<CustomerRow[]>(
    config,
    session.accessToken,
    `customers?id=eq.${encodeFilter(id)}`,
    { method: 'PATCH', body: patch, extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  const updatedRow = updated.ok ? firstRow(updated.data) : null;
  if (!updatedRow) return restFailure(updated.status, 'Customer');

  await recordActivity(config, session, deps, {
    type: 'customer_updated',
    summary: `Customer ${id} updated.`,
    customerId: id,
  });
  return ok(mapCustomer(updatedRow));
}
