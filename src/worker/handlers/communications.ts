/**
 * Communication resources (INTEGRATION_ARCHITECTURE.md §5).
 *
 *   GET/POST /api/communications
 *
 * Honesty rule: this CRM has no sending backend, so a communication can
 * only be stored as `draft` or `queued` and `sent_at` stays NULL. Asking
 * for `sent` is refused with a validation error rather than recorded as a
 * delivery that never happened (review note 3).
 */

import type { WorkerConfig } from '../env.ts';
import type { ResolvedSession } from '../auth.ts';
import type { Communication, CommunicationStatus } from '../../types/models.ts';
import type { CreateCommunicationInput } from '../../types/inputs.ts';
import { validateCommunication } from '../../lib/record-validation.ts';
import { mapCommunication, type CommunicationRow } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import { readJsonObject } from '../http.ts';
import {
  encodeFilter,
  firstRow,
  notFound,
  ok,
  queryString,
  recordActivity,
  requireSession,
  respond,
  restFailure,
  validationError,
  type ResourceDeps,
} from './shared.ts';

const PREFIX = '/api/communications';
const DELIVERABLE_STATUSES: readonly CommunicationStatus[] = ['draft', 'queued'];

export async function handleCommunications(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<Response> {
  const gate = await requireSession(request, config, deps);
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname !== PREFIX) return notFound('This endpoint');
  if (method === 'GET') return respond(session, await listCommunications(url, config, session, deps));
  if (method === 'POST') return respond(session, await createCommunication(request, config, session, deps));
  return notFound('This endpoint');
}

async function listCommunications(
  url: URL,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const params = ['order=created_at.desc'];

  const inquiryId = url.searchParams.get('inquiryId');
  if (inquiryId) params.push(`inquiry_id=eq.${encodeFilter(inquiryId)}`);

  const customerId = url.searchParams.get('customerId');
  if (customerId) params.push(`customer_id=eq.${encodeFilter(customerId)}`);

  const channel = url.searchParams.get('channel');
  if (channel) params.push(`channel=eq.${encodeFilter(channel)}`);

  const limit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
  if (Number.isFinite(limit) && limit > 0) params.push(`limit=${Math.min(limit, 5000)}`);

  const result = await restRequest<CommunicationRow[]>(
    config,
    session.accessToken,
    `communications${queryString(params)}`,
    {},
    deps,
  );
  if (!result.ok) return restFailure(result.status, 'Communication');
  return ok((result.data ?? []).map((row) => mapCommunication(row)));
}

async function createCommunication(
  request: Request,
  config: WorkerConfig,
  session: ResolvedSession,
  deps: ResourceDeps,
): Promise<Response> {
  const read = await readJsonObject(request);
  if (!read.ok) return read.response;

  const input = read.body as unknown as CreateCommunicationInput;
  const issues = validateCommunication(input);
  if (issues.length > 0) return validationError(issues);

  if (input.status !== undefined && !DELIVERABLE_STATUSES.includes(input.status)) {
    return validationError([
      {
        field: 'status',
        message: 'This CRM does not send email: a record can only be saved as draft or queued.',
      },
    ]);
  }

  // The inquiry must exist (foreign key + the UI links records to one).
  const linked = await restRequest<{ id: unknown; customer_id?: unknown }[]>(
    config,
    session.accessToken,
    `inquiries?id=eq.${encodeFilter(input.inquiryId)}&select=id,customer_id&limit=1`,
    {},
    deps,
  );
  if (!linked.ok) return restFailure(linked.status, 'Inquiry');
  const inquiryRow = firstRow(linked.data);
  if (!inquiryRow) return notFound('Inquiry');

  const status: CommunicationStatus = input.status ?? (input.channel === 'note' ? 'draft' : 'queued');
  const row: Record<string, unknown> = {
    inquiry_id: input.inquiryId,
    customer_id: input.customerId ?? (typeof inquiryRow.customer_id === 'string' ? inquiryRow.customer_id : null),
    channel: input.channel,
    direction: input.direction,
    recipient_email: input.recipientEmail,
    subject: input.subject,
    body: input.body,
    template_id: input.templateId ?? null,
    status,
    sent_at: null,
  };

  const created = await restRequest<CommunicationRow[]>(
    config,
    session.accessToken,
    'communications',
    { method: 'POST', body: row, extraHeaders: { Prefer: 'return=representation' } },
    deps,
  );
  const createdRow = created.ok ? firstRow(created.data) : null;
  if (!createdRow) return restFailure(created.status, 'Communication');

  const record = mapCommunication(createdRow);
  await recordActivity(config, session, deps, activityFor(record, input));
  return ok(record);
}

/**
 * One activity row per record, with wording that never claims a delivery
 * ("queued — not sent" says exactly what happened, with no demo
 * vocabulary).
 */
function activityFor(
  record: Communication,
  input: CreateCommunicationInput,
): { type: string; summary: string; inquiryId: string; customerId: string | null } {
  if (record.channel === 'email') {
    return {
      type: 'email_drafted',
      summary: `Email "${record.subject}" recorded for ${record.inquiryId} (not sent).`,
      inquiryId: record.inquiryId,
      customerId: record.customerId,
    };
  }
  if (record.channel === 'note') {
    return {
      type: 'note_added',
      summary: `Internal note added to ${record.inquiryId}.`,
      inquiryId: record.inquiryId,
      customerId: record.customerId,
    };
  }
  return {
    type: 'inquiry_updated',
    summary: `Call logged for ${record.inquiryId}: "${record.subject}" (call happened; no message delivered).`,
    inquiryId: record.inquiryId,
    customerId: record.customerId ?? input.customerId ?? null,
  };
}
