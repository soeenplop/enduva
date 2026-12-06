import {
  createRoutine,
  createRoutineFolder,
  type GeneratedProgram,
  generateRoutines,
  type RoutineData as RoutineBody,
  type RoutineFolder,
} from '@enduva/api-client';
import { RoutineData, RoutineGenerationRequest } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { callApi } from './api.server';

// AI routine generation (task 2.11). Generation waits for the model (synchronous on the
// API); saving puts the drafts the user keeps into a new folder through the routine endpoints.

export type GenerateError =
  | 'ai_consent_required'
  | 'consent_required'
  | 'quota_exceeded'
  | 'not_configured'
  | 'no_program'
  | 'unavailable'
  | 'signed_out'
  | 'account_changed';
export type GenerateResult = { ok: true; program: GeneratedProgram } | { ok: false; error: GenerateError };

const GenerateInput = z.object({ userId: z.uuid(), choices: RoutineGenerationRequest });

export const generateProgram = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof GenerateInput>) => GenerateInput.parse(input))
  .handler(async ({ context, data: { userId, choices } }): Promise<GenerateResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await generateRoutines(choices, api(accessToken));
      if (res.status === 200) return { ok: true, program: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      const code = 'code' in res.data ? res.data.code : undefined;
      if (res.status === 403)
        return { ok: false, error: code === 'ai_consent_required' ? 'ai_consent_required' : 'consent_required' };
      if (code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
      if (code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
      if (code === 'ai_output_invalid') return { ok: false, error: 'no_program' };
      console.error('POST /v1/ai/routine-generations failed', res.status, code);
    } catch (error) {
      console.error('POST /v1/ai/routine-generations failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

const SaveInput = z.object({
  userId: z.uuid(),
  folderName: z.string().trim().min(1).max(100),
  routines: z.array(RoutineData).min(1).max(6),
});

/** Saves the routines, in order, into a new folder. Stops at the first failure; what was saved stays. */
export const saveProgram = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(async ({ context, data: { userId, folderName, routines } }) => {
    const folder = await callApi(
      context.session,
      userId,
      'POST /v1/routine-folders',
      (o) => createRoutineFolder({ name: folderName, sortOrder: 0 }, o),
      201,
      (res) => res.data as RoutineFolder,
    );
    if (!folder.ok) return folder;
    for (const routine of routines) {
      const body = { ...routine, folderId: folder.data.id } as RoutineBody;
      const saved = await callApi(
        context.session,
        userId,
        'POST /v1/routines',
        (o) => createRoutine(body, o),
        201,
        () => true as const,
      );
      if (!saved.ok) return saved;
    }
    return { ok: true as const, data: folder.data.id };
  });
