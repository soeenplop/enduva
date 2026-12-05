import { type ActivityAnalysis, getActivityAnalysis, regenerateActivityAnalysis } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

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

const AnalysisInput = z.object({ userId: z.uuid(), activityId: z.uuid() });

/** Reads the AI analysis of an activity (`GET /v1/activities/{id}/analysis`). */
export const getActivityAnalysisState = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnalysisInput>) => AnalysisInput.parse(input))
  .handler(async ({ context, data: { userId, activityId } }): Promise<ActivityAnalysisOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await getActivityAnalysis(activityId, api(accessToken));
    if (res.status === 200) return res.data;
    if (res.status === 404) return 'not_found';
    if (res.status === 403) return 'consent_required';
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/activities/{id}/analysis failed', res.status);
    throw new Error('Activity analysis unavailable');
  });

/** Queues a (new) analysis (`POST /v1/activities/{id}/analysis/regenerate`). Idempotent while one is pending. */
export const requestActivityAnalysis = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnalysisInput>) => input)
  .handler(async ({ context, data }): Promise<ActivityAnalysisRequestResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = AnalysisInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'not_found' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await regenerateActivityAnalysis(input.data.activityId, api(accessToken));
      if (res.status === 202) return { ok: true, analysis: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      if (res.status === 403) {
        return {
          ok: false,
          error: res.data.code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required',
        };
      }
      if (res.status === 429 && res.data.code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
      if (res.status === 503 && res.data.code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
      console.error('POST /v1/activities/{id}/analysis/regenerate failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/activities/{id}/analysis/regenerate failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
