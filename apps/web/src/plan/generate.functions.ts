import { deletePlan, generatePlan, type TrainingPlanDetail } from '@enduva/api-client';
import { PlanGenerationRequest } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { visitorHeaders } from '../api/visitor.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import type { GenerateError } from '../strength/generate.functions';
import { callApi } from '../strength/api.server';

// AI plan generation (task 4.2, #652). The API answers with the plan it already saved (`active`, source `ai`), so the
// page shows that plan as the draft: keeping it needs no call, discarding it deletes the plan.

/** Like routine generation: the API's two model calls of up to 60 s each, its checks and a margin. */
const GENERATION_TIMEOUT_MS = 150_000;

export type PlanGenerateResult = { ok: true; plan: TrainingPlanDetail } | { ok: false; error: GenerateError };

const GenerateInput = z.object({ userId: z.uuid(), choices: PlanGenerationRequest });

export const generateTrainingPlan = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof GenerateInput>) => GenerateInput.parse(input))
  .handler(async ({ context, data: { userId, choices } }): Promise<PlanGenerateResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await generatePlan(choices, {
        ...api(accessToken),
        signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
        // Throttled per visitor, not per web server; never follow a redirect with the secret.
        headers: visitorHeaders(),
        redirect: 'error',
      });
      if (res.status === 201) return { ok: true, plan: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      const code = 'code' in res.data ? res.data.code : undefined;
      if (res.status === 403)
        return { ok: false, error: code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required' };
      if (code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
      if (code === 'rate_limited') return { ok: false, error: 'busy' };
      if (code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
      if (code === 'ai_output_invalid') return { ok: false, error: 'no_program' };
      console.error('POST /v1/ai/plan-generations failed', res.status, code);
    } catch (error) {
      console.error('POST /v1/ai/plan-generations failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

const DeleteInput = z.object({ userId: z.uuid(), id: z.uuid() });

/** Discards a generated plan: deletes it with its sessions. */
export const discardTrainingPlan = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DeleteInput>) => DeleteInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/plans/{id}',
      (o) => deletePlan(id, o),
      204,
      () => null,
    ),
  );
