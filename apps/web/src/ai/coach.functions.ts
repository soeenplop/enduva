import {
  type CoachCard,
  type CoachThread,
  deleteCoachThread,
  getCoachThread,
  undoCoachChange,
} from '@enduva/api-client';
import { COACH_MESSAGE_MAX_LENGTH } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { getRequest } from '@tanstack/react-start/server';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import type { AuthSession } from '../auth/gotrue.server';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

// The coach chat (#86, ADR-0011): the thread, a message and the coach's reply, undoing a change and deleting the
// history. Like the other AI calls, a call for another account than the one signed in answers `account_changed`.

/** Why a coach call failed, as the page shows it. */
export type CoachError =
  | 'signed_out'
  | 'account_changed'
  | 'consent_required'
  | 'ai_consent_required'
  | 'quota_exceeded'
  | 'busy'
  | 'not_configured'
  | 'invalid'
  | 'not_found'
  | 'change_conflict'
  | 'unavailable';
export type CoachOutcome<T> = { ok: true; data: T } | { ok: false; error: CoachError };

interface ApiResponse {
  readonly status: number;
  readonly data: unknown;
}

const UserInput = z.object({ userId: z.uuid() });
const MessageInput = UserInput.extend({ text: z.string().trim().min(1).max(COACH_MESSAGE_MAX_LENGTH) });
const ChangeInput = UserInput.extend({ id: z.uuid() });

function errorOf(res: ApiResponse): CoachError | undefined {
  const code = (res.data as { code?: unknown } | null)?.code;
  if (res.status === 403) return code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required';
  if (res.status === 429) return code === 'ai_quota_exceeded' ? 'quota_exceeded' : 'busy';
  if (res.status === 503 && code === 'ai_unavailable') return 'not_configured';
  if (res.status === 409 && code === 'coach_change_conflict') return 'change_conflict';
  if (res.status === 404) return 'not_found';
  if (res.status === 400) return 'invalid';
  return undefined;
}

async function call<T>(
  session: AuthSession | null,
  userId: string,
  label: string,
  request: (options: ReturnType<typeof api>) => Promise<ApiResponse>,
  okStatus: number,
  map: (data: unknown) => T,
): Promise<CoachOutcome<T>> {
  if (session === null) return { ok: false, error: 'signed_out' };
  if (readClaims(session.accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await request(api(session.accessToken));
    if (res.status === okStatus) return { ok: true, data: map(res.data) };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    const error = errorOf(res);
    if (error !== undefined) return { ok: false, error };
    console.error(`${label} failed`, res.status);
  } catch (error) {
    console.error(`${label} failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}

const ThreadInput = UserInput.extend({ recover: z.boolean().optional() });
export const getThread = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ThreadInput>) => ThreadInput.parse(input))
  .handler(({ context, data: { userId, recover } }) =>
    call(
      context.session,
      userId,
      'GET /v1/ai/coach/messages',
      (o) =>
        getCoachThread(
          recover ? { ...o, headers: { 'x-coach-recover': '1' }, signal: AbortSignal.timeout(165_000) } : o,
        ),
      200,
      (d) => d as CoachThread,
    ),
  );

export const sendMessage = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof MessageInput>) => MessageInput.parse(input))
  .handler(async ({ context, data: { userId, text } }) => {
    const fail = (error: CoachError) =>
      new Response(null, { status: 400, headers: { 'x-coach-error': error, 'cache-control': 'no-store' } });
    if (!context.session) return fail('signed_out');
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return fail('account_changed');
    const response = await fetch(new URL('/v1/ai/coach/messages', api(accessToken).baseUrl), {
      method: 'POST',
      cache: 'no-store',
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([getRequest().signal, AbortSignal.timeout(165_000)]),
    });
    if (response.status === 401) {
      await dropSession();
      return fail('signed_out');
    }
    if (!response.ok) return fail(errorOf({ status: response.status, data: await response.json() }) ?? 'unavailable');
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) return fail('unavailable');
    return new Response(response.body, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
        'x-vercel-ai-ui-message-stream': 'v1',
      },
    });
  });

export const undoChange = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ChangeInput>) => ChangeInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    call(
      context.session,
      userId,
      'POST /v1/ai/coach/changes/{id}/undo',
      (o) => undoCoachChange(id, o),
      200,
      (d) => d as CoachCard,
    ),
  );

export const deleteThread = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    call(
      context.session,
      userId,
      'DELETE /v1/ai/coach/messages',
      (o) => deleteCoachThread(o),
      204,
      () => true as const,
    ),
  );
