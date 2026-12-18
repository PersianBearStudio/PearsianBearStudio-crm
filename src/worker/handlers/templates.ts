/**
 * Email template resources (INTEGRATION_ARCHITECTURE.md §5).
 *
 *   GET/POST        /api/templates
 *   GET/PATCH/DELETE /api/templates/:id
 *   POST            /api/templates/:id/duplicate
 *
 * System templates ship with the migration and are protected: they can be
 * read, edited and duplicated, but never deleted (409 conflict) - the same
 * rule the UI already enforces.
 */

import type { WorkerConfig } from '../env.ts';
import type { ResolvedSession } from '../auth.ts';
import type { EmailTemplate } from '../../types/models.ts';
import type { CreateTemplateInput, UpdateTemplateInput } from '../../types/inputs.ts';
import { validateTemplate, validateTemplateCreate } from '../../lib/record-validation.ts';
import { mapTemplate, type TemplateRow } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import { readJsonObject } from '../http.ts';
import {
  conflict,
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

const PREFIX = '/api/templates';
const DUPLICATE_SUFFIX = '/duplicate';

export async function handleTemplates(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<Response> {
  const gate = await requireSession(request, config, deps);
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const pathname = url.pathname;

  const isDuplicate = pathname.endsWith(DUPLICATE_SUFFIX);
  const basePath = isDuplicate ? pathname.slice(0, -DUPLICATE_SUFFIX.length) : pathname;
  const id = idFromPath(basePath, `${PREFIX}/`);

  if (id === null) {
    if (method === 'GET') return respond(session, await listTemplates(config, session, deps));
    if (method === 'POST') return respond(session, await createTemplate(request, config, session, deps));
    return notFound('This endpoint');
  }

  if (isDuplicate) {
    if (method === 'POST') return respond(session, await duplicateTemplate(id, config, session, deps));
    return notFound('This endpoint');
  }

  if (method === 'GET') return respond(session, await getTemplate(id, config, session, deps));
  if (method === 'PATCH') return respond(session, await patchTemplate(request, id, config, session, deps));
  if (method === 'DELETE') return respond(session, await deleteTemplate(id, config, session, deps));
  return notFound('This endpoint');
}

async function listTemplates(
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const result = await restRequest<TemplateRow[]>(
    config,
    session.accessToken,
    'email_templates?order=created_at.asc,id.asc',
    {},
    deps,
  );
  if (!result.ok) return restFailure(result.status, 'Template');
  return ok((result.data ?? []).map((row) => mapTemplate(row)));
}

async function loadTemplate(
  config: WorkerConfig,
  accessToken: string,
  id: string,
  deps: ResourceDeps,
): Promise<LoadResult<EmailTemplate>> {
  const result = await restRequest<TemplateRow[]>(
    config,
    accessToken,
    `email_templates?id=eq.${encodeFilter(id)}&limit=1`,
    {},
    deps,
  );
  if (!result.ok) return { ok: false, response: restFailure(result.status, 'Template') };
  const row = firstRow(result.data);
  if (!row) return { ok: true, value: null };
  return { ok: true, value: mapTemplate(row) };
}

async function getTemplate(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadTemplate(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  if (loaded.value === null) return notFound('Template');
  return ok(loaded.value);
}

async function createTemplate(
  request: Request,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;

  const input = read.body as unknown as CreateTemplateInput;
  const issues = validateTemplateCreate(input);
  if (issues.length > 0) return validationError(issues);

  const created = await restRequest<TemplateRow[]>(
    config,
    session.accessToken,
    'email_templates',
    {
      method: 'POST',
      body: {
        name: input.name.trim(),
        category: input.category,
        subject: input.subject,
        body: input.body,
        is_system: false,
      },
      extraHeaders: { Prefer: 'return=representation' },
    },
    deps,
  );
  const createdRow = created.ok ? firstRow(created.data) : null;
  if (!createdRow) return restFailure(created.status, 'Template');

  const template = mapTemplate(createdRow);
  await recordActivity(config, session, deps, {
    type: 'template_created',
    summary: `Template "${template.name}" created.`,
  });
  return ok(template);
}

async function patchTemplate(
  request: Request,
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;
  const body = read.body;

  const loaded = await loadTemplate(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const current = loaded.value;
  if (current === null) return notFound('Template');

  const fields: Partial<UpdateTemplateInput> = {};
  if (body.name !== undefined) fields.name = String(body.name);
  if (body.category !== undefined) fields.category = body.category as UpdateTemplateInput['category'];
  if (body.subject !== undefined) fields.subject = String(body.subject);
  if (body.body !== undefined) fields.body = String(body.body);

  const issues = validateTemplate(fields);
  if (issues.length > 0) return validationError(issues);

  const patch: Record<string, unknown> = {};
  if (fields.name !== undefined && fields.name !== current.name) patch.name = fields.name;
  if (fields.category !== undefined && fields.category !== current.category) patch.category = fields.category;
  if (fields.subject !== undefined && fields.subject !== current.subject) patch.subject = fields.subject;
  if (fields.body !== undefined && fields.body !== current.body) patch.body = fields.body;
  if (Object.keys(patch).length === 0) return ok(current);

  const updated = await restRequest<TemplateRow[]>(
    config,
    session.accessToken,
    `email_templates?id=eq.${encodeFilter(id)}`,
    { method: 'PATCH', body: patch, extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  const updatedRow = updated.ok ? firstRow(updated.data) : null;
  if (!updatedRow) return restFailure(updated.status, 'Template');

  const template = mapTemplate(updatedRow);
  await recordActivity(config, session, deps, {
    type: 'template_updated',
    summary: `Template "${template.name}" updated.`,
  });
  return ok(template);
}

async function duplicateTemplate(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadTemplate(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const source = loaded.value;
  if (source === null) return notFound('Template');

  const created = await restRequest<TemplateRow[]>(
    config,
    session.accessToken,
    'email_templates',
    {
      method: 'POST',
      body: {
        name: `${source.name} (copy)`,
        category: source.category,
        subject: source.subject,
        body: source.body,
        is_system: false,
      },
      extraHeaders: { Prefer: 'return=representation' },
    },
    deps,
  );
  const copyRow = created.ok ? firstRow(created.data) : null;
  if (!copyRow) return restFailure(created.status, 'Template');

  const copy = mapTemplate(copyRow);
  await recordActivity(config, session, deps, {
    type: 'template_created',
    summary: `Template "${source.name}" duplicated as "${copy.name}".`,
  });
  return ok(copy);
}

async function deleteTemplate(
  id: string,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const loaded = await loadTemplate(config, session.accessToken, id, deps);
  if (!loaded.ok) return loaded.response;
  const template = loaded.value;
  if (template === null) return notFound('Template');
  if (template.isSystem) {
    return conflict('System templates cannot be deleted - duplicate it instead.');
  }

  const deleted = await restRequest<TemplateRow[]>(
    config,
    session.accessToken,
    `email_templates?id=eq.${encodeFilter(id)}&select=id`,
    { method: 'DELETE', extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  if (!deleted.ok) return restFailure(deleted.status, 'Template');
  if (!deleted.data || deleted.data.length === 0) return notFound('Template');

  await recordActivity(config, session, deps, {
    type: 'template_deleted',
    summary: `Template "${template.name}" deleted.`,
  });
  return ok({ deleted: true });
}
