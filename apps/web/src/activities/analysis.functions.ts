import {
  type ActivityAnalysis,
  getActivityAnalysis,
  getWorkoutAnalysis,
  regenerateActivityAnalysis,
  regenerateWorkoutAnalysis,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

// The post-session AI analysis of an endurance activity (task 1.9) and of a strength workout (#520). Both endpoints
// share one shape (`WorkoutAnalysis` is `ActivityAnalysis`) and the same error codes.

/** The analysis, or why it can't be read: `consent_required` (no `health_data`), `account_changed`, `null` (signed out). */
export type ActivityAnalysisOutcome = ActivityAnalysis | 'consent_required' | 'not_found' | 'account_changed' | null;

export type ActivityAnalysisRequestResult =
  | { ok: true; analysis: ActivityAnalysis }
  | {
      ok: false;
      error:
        | 'ai_consent_required'
        | 'consent_required'
        | 'quota_exceeded'
        | 'not_configured'
        | 'not_found'
        | 'unavailable'
        | 'signed_out'
        | 'account_changed';
    };

type Fetch = typeof getActivityAnalysis | typeof getWorkoutAnalysis;
type Regenerate = typeof regenerateActivityAnalysis | typeof regenerateWorkoutAnalysis;
interface Session {
  readonly accessToken: string;
}

async function readState(
  session: Session | null,
  userId: string,
  id: string,
  fetch: Fetch,
  path: string,
): Promise<ActivityAnalysisOutcome> {
  if (session === null) return null;
  const { accessToken } = session;
  if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
  const res = await fetch(id, api(accessToken));
  if (res.status === 200) return res.data;
  if (res.status === 404) return 'not_found';
  if (res.status === 403) return 'consent_required';
  if (res.status === 401) {
    await dropSession();
    return null;
  }
  console.error(`GET ${path} failed`, res.status);
  throw new Error('Analysis unavailable');
}

async function regenerate(
  session: Session | null,
  input: { userId: string; id: string } | null,
  call: Regenerate,
  path: string,
): Promise<ActivityAnalysisRequestResult> {
  if (session === null) return { ok: false, error: 'signed_out' };
  if (input === null) return { ok: false, error: 'not_found' };
  const { accessToken } = session;
  if (readClaims(accessToken)?.sub !== input.userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await call(input.id, api(accessToken));
    if (res.status === 202) return { ok: true, analysis: res.data };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 404) return { ok: false, error: 'not_found' };
    if (res.status === 403) {
      return { ok: false, error: res.data.code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required' };
    }
    if (res.status === 429 && res.data.code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
    if (res.status === 503 && res.data.code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
    console.error(`POST ${path} failed`, res.status, res.data.code);
  } catch (error) {
    console.error(`POST ${path} failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}

const AnalysisInput = z.object({ userId: z.uuid(), activityId: z.uuid() });
const WorkoutAnalysisInput = z.object({ userId: z.uuid(), workoutId: z.uuid() });

/** Reads the AI analysis of an activity (`GET /v1/activities/{id}/analysis`). */
export const getActivityAnalysisState = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnalysisInput>) => AnalysisInput.parse(input))
  .handler(({ context, data: { userId, activityId } }) =>
    readState(context.session, userId, activityId, getActivityAnalysis, '/v1/activities/{id}/analysis'),
  );

/** Queues a (new) analysis (`POST /v1/activities/{id}/analysis/regenerate`). Idempotent while one is pending. */
export const requestActivityAnalysis = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnalysisInput>) => input)
  .handler(({ context, data }) => {
    const parsed = AnalysisInput.safeParse(data);
    const input = parsed.success ? { userId: parsed.data.userId, id: parsed.data.activityId } : null;
    return regenerate(context.session, input, regenerateActivityAnalysis, '/v1/activities/{id}/analysis/regenerate');
  });

/** Reads the AI analysis of a strength workout (`GET /v1/workouts/{id}/analysis`). */
export const getWorkoutAnalysisState = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof WorkoutAnalysisInput>) => WorkoutAnalysisInput.parse(input))
  .handler(({ context, data: { userId, workoutId } }) =>
    readState(context.session, userId, workoutId, getWorkoutAnalysis, '/v1/workouts/{id}/analysis'),
  );

/** Queues a (new) workout analysis (`POST /v1/workouts/{id}/analysis/regenerate`). Idempotent while one is pending. */
export const requestWorkoutAnalysis = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof WorkoutAnalysisInput>) => input)
  .handler(({ context, data }) => {
    const parsed = WorkoutAnalysisInput.safeParse(data);
    const input = parsed.success ? { userId: parsed.data.userId, id: parsed.data.workoutId } : null;
    return regenerate(context.session, input, regenerateWorkoutAnalysis, '/v1/workouts/{id}/analysis/regenerate');
  });
