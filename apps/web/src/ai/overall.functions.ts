import {
  generateOverallAnalysis,
  getOverallAnalysis,
  listOverallAnalyses,
  type OverallAnalysis,
  type OverallAnalysisList,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

/** The versions, or why they can't be read: `consent_required` (no `health_data`), `account_changed`, `null` (signed out). */
export type OverallAnalysisListOutcome = OverallAnalysisList | 'consent_required' | 'account_changed' | null;

/** One version with its output, or why it can't be read. */
export type OverallAnalysisOutcome = OverallAnalysis | 'consent_required' | 'not_found' | 'account_changed' | null;

export type OverallAnalysisRequestResult =
  | { ok: true; analysis: OverallAnalysis }
  | {
      ok: false;
      error:
        | 'ai_consent_required'
        | 'consent_required'
        | 'quota_exceeded'
        | 'not_configured'
        | 'unavailable'
        | 'signed_out'
        | 'account_changed';
    };

const UserInput = z.object({ userId: z.uuid() });
const VersionInput = z.object({ userId: z.uuid(), id: z.uuid() });

/** Lists the versions of the overall analysis (`GET /v1/ai/overall-analyses`), newest first, without their output. */
export const getOverallAnalysisList = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<OverallAnalysisListOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await listOverallAnalyses(api(accessToken));
    if (res.status === 200) return res.data;
    if (res.status === 403) return 'consent_required';
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/ai/overall-analyses failed', res.status);
    throw new Error('Overall analyses unavailable');
  });

/** Reads one version with its output (`GET /v1/ai/overall-analyses/{id}`). */
export const getOverallAnalysisVersion = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(async ({ context, data: { userId, id } }): Promise<OverallAnalysisOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await getOverallAnalysis(id, api(accessToken));
    if (res.status === 200) return res.data;
    if (res.status === 404 || res.status === 400) return 'not_found';
    if (res.status === 403) return 'consent_required';
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/ai/overall-analyses/{id} failed', res.status);
    throw new Error('Overall analysis unavailable');
  });

/** Queues a new version (`POST /v1/ai/overall-analyses`). Idempotent while one is pending. */
export const requestOverallAnalysis = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => input)
  .handler(async ({ context, data }): Promise<OverallAnalysisRequestResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = UserInput.safeParse(data);
    const { accessToken } = context.session;
    if (!input.success || readClaims(accessToken)?.sub !== input.data.userId) {
      return { ok: false, error: 'account_changed' };
    }
    try {
      const res = await generateOverallAnalysis(api(accessToken));
      if (res.status === 202) return { ok: true, analysis: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 403) {
        return {
          ok: false,
          error: res.data.code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required',
        };
      }
      if (res.status === 429 && res.data.code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
      if (res.status === 503 && res.data.code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
      console.error('POST /v1/ai/overall-analyses failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/ai/overall-analyses failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
