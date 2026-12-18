/**
 * Activity feed (INTEGRATION_ARCHITECTURE.md §5).
 *
 *   GET /api/activity?inquiryId&limit
 *
 * Read-only: the log is append-only in the database (no update/delete
 * policy), and rows are written by the mutation handlers and by the auth
 * endpoints, never by the client.
 */

import type { WorkerConfig } from '../env.ts';
import { mapActivity, type ActivityRow } from '../mappers.ts';
import { restRequest } from '../supabase.ts';
import {
  encodeFilter,
  notFound,
  ok,
  queryString,
  requireSession,
  respond,
  restFailure,
  type ResourceDeps,
} from './shared.ts';

const PREFIX = '/api/activity';

export async function handleActivity(
  request: Request,
  config: WorkerConfig,
  deps: ResourceDeps,
): Promise<Response> {
  const gate = await requireSession(request, config, deps);
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  if (request.method.toUpperCase() !== 'GET' || url.pathname !== PREFIX) {
    return notFound('This endpoint');
  }

  const params = ['order=created_at.desc'];

  const inquiryId = url.searchParams.get('inquiryId');
  if (inquiryId) params.push(`inquiry_id=eq.${encodeFilter(inquiryId)}`);

  const limit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
  if (Number.isFinite(limit) && limit > 0) params.push(`limit=${Math.min(limit, 5000)}`);

  const result = await restRequest<ActivityRow[]>(
    config,
    session.accessToken,
    `activity_logs${queryString(params)}`,
    {},
    deps,
  );
  if (!result.ok) return restFailure(result.status, 'Activity entry');
  return respond(session, ok((result.data ?? []).map((row) => mapActivity(row))));
}
