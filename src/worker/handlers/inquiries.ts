/**
 * Inquiry resources (INTEGRATION_ARCHITECTURE.md §5).
 *
 *   GET    /api/inquiries?q&status&type&sort&order
 *   GET    /api/inquiries/:id
 *   POST   /api/inquiries
 *   PATCH  /api/inquiries/:id      (fields, status and notes in one call)
 *   DELETE /api/inquiries/:id
 *
 * `internalNotes` is not a column: the PATCH routes it to `inquiry_notes`
 * (append-only, author = the JWT user) and reads project the newest note
 * body back onto the field, so the UI shape stays exactly as it was.
 *
 * Activity: one row per mutation, actor = Supabase user id, and a status
 * change logs one `status_changed` row rather than a duplicate pair
 * (review note 1).
 */

import type { WorkerConfig } from '../env.ts';
import type { ResolvedSession } from '../auth.ts';
import type { Inquiry, InquiryStatus } from '../../types/models.ts';
import type { CreateInquiryInput, UpdateInquiryInput } from '../../types/inputs.ts';
import { isInquiryStatus, STATUS_META } from '../../lib/status.ts';
import { validateInquiry } from '../../lib/record-validation.ts';
import { mapInquiry, type InquiryRow } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import { apiError, readJsonObject } from '../http.ts';
import {
  encodeFilter,
  firstRow,
  idFromPath,
  notFound,
  ok,
  queryString,
  recordActivity,
  requireSession,
  respond,
  restFailure,
  searchFilter,
  validationError,
  type LoadResult,
  type ResourceDeps,
} from './shared.ts';

const PREFIX = '/api/inquiries';

/** Free-text search columns, mirroring the old in-memory filter. */
const SEARCH_COLUMNS = ['full_name', 'email', 'company_name', 'id', 'project_type'];

const SORT_COLUMNS = {
  submittedAt: 'submitted_at',
  updatedAt: 'updated_at',
  fullName: 'full_name',
} as const;

type SortKey = keyof typeof SORT_COLUMNS | 'status';

/** camelCase patch key -> snake_case column. */
const PATCH_COLUMNS = {
  fullName: 'full_name',
  email: 'email',
  companyName: 'company_name',
  projectType: 'project_type',
  projectDescription: 'project_description',
  targetAudience: 'target_audience',
  currentWebsiteUrl: 'current_website_url',
  customerProblem: 'customer_problem',
  expectedTimeline: 'expected_timeline',
  budget: 'budget',
  additionalDetails: 'additional_details',
  customerId: 'customer_id',
} as const satisfies Record<string, string>;

type PatchKey = keyof typeof PATCH_COLUMNS & keyof UpdateInquiryInput & keyof Inquiry;
const PATCH_KEYS = Object.keys(PATCH_COLUMNS) as PatchKey[];

export async function handleInquiries(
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
    if (method === 'GET') return respond(session, await listInquiries(url, config, session, deps));
    if (method === 'POST') return respond(session, await createInquiry(request, config, session, deps));
    return notFound('This endpoint');
  }

  if (method === 'GET') return respond(session, await getInquiry(id, config, session, deps));
  if (method === 'PATCH') return respond(session, await patchInquiry(request, id, config, session, deps));
  if (method === 'DELETE') return respond(session, await deleteInquiry(id, config, session, deps));
  return notFound('This endpoint');
}

// --- reads -----------------------------------------------------------------

async function listInquiries(
  url: URL,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const params: string[] = [];
  const search = searchFilter(SEARCH_COLUMNS, url.searchParams.get('q') ?? '');
  if (search !== '') params.push(search);

  const status = url.searchParams.get('status');
  if (status !== null && status !== '' && status !== 'all') {
    if (!isInquiryStatus(status)) {
      return apiError(400, 'validation_failed', 'That status filter does not exist.');
    }
    params.push(`status=eq.${status}`);
  }

  const projectType = url.searchParams.get('type');
  if (projectType !== null && projectType !== '') {
    params.push(`project_type=eq.${encodeFilter(projectType)}`);
  }

  const sortRaw = url.searchParams.get('sort') ?? 'submittedAt';
  const sortKey: SortKey = sortRaw === 'status' || sortRaw in SORT_COLUMNS ? (sortRaw as SortKey) : 'submittedAt';
  const direction = url.searchParams.get('order') === 'asc' ? 1 : -1;
  // `status` sorts by workflow order, which the database cannot express;
  // everything else is ordered server-side too, and the Worker re-asserts
  // the final order so results match the previous in-memory behaviour.
  params.push(
    `order=${sortKey === 'status' ? 'submitted_at.desc' : `${SORT_COLUMNS[sortKey as keyof typeof SORT_COLUMNS]}.${direction === 1 ? 'asc' : 'desc'}`}`,
  );

  const result = await restRequest<InquiryRow[]>(
    config,
    session.accessToken,
    `inquiries${queryString(params)}`,
    {},
    deps,
  );
  if (!result.ok) return restFailure(result.status, 'Inquiry');

  const items = (result.data ?? []).map((row) => mapInquiry(row));
  items.sort((a, b) => compareInquiries(a, b, sortKey, direction));
  return ok(items);
}

/**
 * Same comparator as the repository this replaces: status follows the
 * workflow order from lib/status.ts, never raw string order (review R3).
 */
function compareInquiries(a: Inquiry, b: Inquiry, sortKey: SortKey, direction: number): number {
  let cmp: number;
  if (sortKey === 'status') {
    cmp = STATUS_META[a.status].order - STATUS_META[b.status].order;
  } else {
    const av = a[sortKey];
    const bv = b[sortKey];
    cmp = av < bv ? -1 : av > bv ? 1 : 0;
  }
  return cmp * direction;
}

/** Newest note body projected onto `internalNotes` ('' when none exist). */
async function latestNote(
  config: WorkerConfig,
  accessToken: string,
  inquiryId: string,
  deps: ResourceDeps,
): Promise<string> {
  const result = await restRequest<{ body: unknown }[]>(
    config,
    accessToken,
    `inquiry_notes?inquiry_id=eq.${encodeFilter(inquiryId)}&select=body&order=created_at.desc&limit=1`,
    {},
    deps,
  );
  const row = firstRow(result.data);
  if (!result.ok || !row) return '';
  const body = row.body;
  return typeof body === 'string' ? body : '';
}

async function loadInquiry(
  config: WorkerConfig,
  accessToken: string,
  id: string,
  deps: ResourceDeps,
): Promise<LoadResult<Inquiry>> {
  const result = await restRequest<InquiryRow[]>(
    config,
    accessToken,
    `inquiries?id=eq.${encodeFilter(id)}&limit=1`,
    {},
    deps,
  );
  if (!result.ok) return { ok: false, response: restFailure(result.status, 'Inquiry') };
  const row = firstRow(result.data);
  if (!row) return { ok: true, value: null };
  return { ok: true, value: mapInquiry(row, await latestNote(config, accessToken, id, deps)) };
}

async function getInquiry(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadInquiry(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  if (loaded.value === null) return notFound('Inquiry');
  return ok(loaded.value);
}

// --- create ----------------------------------------------------------------

async function createInquiry(
  request: Request,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;

  const input = read.body as unknown as CreateInquiryInput;
  const issues = validateInquiry(input);
  if (issues.length > 0) return validationError(issues);

  const row: Record<string, unknown> = {
    full_name: input.fullName.trim(),
    email: input.email.trim(),
    company_name: input.companyName ?? null,
    project_type: input.projectType,
    project_description: input.projectDescription,
    target_audience: input.targetAudience,
    current_website_url: input.currentWebsiteUrl ?? null,
    customer_problem: input.customerProblem,
    expected_timeline: input.expectedTimeline,
    budget: input.budget,
    additional_details: input.additionalDetails ?? null,
    status: 'pending_review',
    source: 'crm',
    customer_id: input.customerId ?? null,
  };

  const created = await restRequest<InquiryRow[]>(
    config,
    session.accessToken,
    'inquiries',
    { method: 'POST', body: row, extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  const createdRow = created.ok ? firstRow(created.data) : null;
  if (!createdRow) return restFailure(created.status, 'Inquiry');

  const inquiryId = typeof createdRow.id === 'string' ? createdRow.id : '';
  const notes = typeof input.internalNotes === 'string' ? input.internalNotes.trim() : '';
  if (inquiryId !== '' && notes !== '') {
    await restRequest(
      config,
      session.accessToken,
      'inquiry_notes',
      {
        method: 'POST',
        body: { inquiry_id: inquiryId, body: notes, author_id: session.user.id },
        extraHeaders: { Prefer: 'return=minimal' },
      },
      deps,
    );
  }

  const fullName = typeof createdRow.full_name === 'string' ? createdRow.full_name : '';
  const projectType = typeof createdRow.project_type === 'string' ? createdRow.project_type : '';
  const companyName = typeof createdRow.company_name === 'string' ? createdRow.company_name : '';
  await recordActivity(config, session, deps, {
    type: 'inquiry_created',
    summary: `New inquiry from ${fullName}${companyName ? ` (${companyName})` : ''} - ${projectType}.`,
    inquiryId,
    customerId: typeof createdRow.customer_id === 'string' ? createdRow.customer_id : null,
  });

  return ok(mapInquiry(createdRow, notes));
}

// --- patch -----------------------------------------------------------------

async function patchInquiry(
  request: Request,
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;
  const body = read.body;

  const loaded = await loadInquiry(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const current = loaded.value;
  if (current === null) return notFound('Inquiry');

  const fields: Partial<CreateInquiryInput> = {};
  for (const key of PATCH_KEYS) {
    if (body[key] !== undefined) (fields as Record<string, unknown>)[key] = body[key];
  }

  let nextStatus: InquiryStatus | undefined;
  if (body.status !== undefined) {
    if (!isInquiryStatus(body.status)) {
      return validationError([{ field: 'status', message: `"${String(body.status)}" is not a valid inquiry status.` }]);
    }
    nextStatus = body.status;
  }

  const issues = validateInquiry(fields);
  if (issues.length > 0) return validationError(issues);

  const nextNote =
    body.internalNotes === undefined ? null : typeof body.internalNotes === 'string' ? body.internalNotes : '';
  const notesChanged = nextNote !== null && nextNote !== current.internalNotes;

  const changedKeys = PATCH_KEYS.filter(
    (key) => fields[key] !== undefined && fields[key] !== current[key],
  );
  const statusChanged = nextStatus !== undefined && nextStatus !== current.status;

  const patch: Record<string, unknown> = {};
  for (const key of changedKeys) patch[PATCH_COLUMNS[key]] = fields[key];
  if (nextStatus !== undefined && statusChanged) patch.status = nextStatus;

  if (Object.keys(patch).length === 0 && !notesChanged) {
    return ok(current);
  }

  if (Object.keys(patch).length > 0) {
    const updated = await restRequest<InquiryRow[]>(
      config,
      session.accessToken,
      `inquiries?id=eq.${encodeFilter(id)}`,
      { method: 'PATCH', body: patch, extraHeaders: { Prefer: 'return=representation' } },
      deps,
    );
    if (!updated.ok || !updated.data || updated.data.length === 0) {
      return restFailure(updated.status, 'Inquiry');
    }
  }

  if (notesChanged && nextNote !== null) {
    const saved = await restRequest(
      config,
      session.accessToken,
      'inquiry_notes',
      {
        method: 'POST',
        body: { inquiry_id: id, body: nextNote, author_id: session.user.id },
        extraHeaders: { Prefer: 'return=minimal' },
      },
      deps,
    );
    if (!saved.ok) return restFailure(saved.status, 'Inquiry note');
  }

  // Exactly one activity row, most significant change first (review note 1).
  if (statusChanged && nextStatus !== undefined) {
    await recordActivity(config, session, deps, {
      type: 'status_changed',
      summary: `Status changed from ${current.status} to ${nextStatus} on ${id}.`,
      inquiryId: id,
      customerId: current.customerId,
    });
  } else if (notesChanged) {
    await recordActivity(config, session, deps, {
      type: 'note_added',
      summary: `Internal note added to ${id}.`,
      inquiryId: id,
      customerId: current.customerId,
    });
  } else if (changedKeys.length > 0) {
    await recordActivity(config, session, deps, {
      type: 'inquiry_updated',
      summary: `Inquiry ${id} updated (${changedKeys.join(', ')}).`,
      inquiryId: id,
      customerId: current.customerId,
    });
  }

  const refreshed = await loadInquiry(config, session.accessToken, id, deps);
  return ok(refreshed.ok && refreshed.value !== null ? refreshed.value : current);
}

// --- delete ----------------------------------------------------------------

async function deleteInquiry(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadInquiry(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const current = loaded.value;
  if (current === null) return notFound('Inquiry');

  const deleted = await restRequest<InquiryRow[]>(
    config,
    session.accessToken,
    `inquiries?id=eq.${encodeFilter(id)}&select=id`,
    { method: 'DELETE', extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  if (!deleted.ok) return restFailure(deleted.status, 'Inquiry');
  if (!deleted.data || deleted.data.length === 0) return notFound('Inquiry');

  await recordActivity(config, session, deps, {
    type: 'inquiry_deleted',
    summary: `Inquiry ${id} deleted (${current.fullName}) with its communication records.`,
    inquiryId: id,
    customerId: current.customerId,
  });

  return ok({ deleted: true });
}
