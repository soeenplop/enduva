import {
  type GeneratedProgram,
  generateRoutines,
  type SyncPushRequest,
  type SyncPushResponse,
  syncPush,
} from '@enduva/api-client';
import { RoutineData, RoutineGenerationRequest, type SyncMutation } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { visitorHeaders } from '../api/visitor.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { callApi } from './api.server';
import {
  folderFailure,
  programMutations,
  replaceFolderIdentity,
  retryIdentity,
  savable,
  savedAll,
} from './program-save';

// AI routine generation (task 2.11). Generation waits for the model (synchronous on the API); saving puts the
// program into a new folder using idempotent sync mutations (program-save.ts).

/**
 * How long a generation may take: the API's two model calls of up to 60 s each, its checks and a margin. A shorter
 * deadline would drop programs the API still makes (and counts).
 */
const GENERATION_TIMEOUT_MS = 150_000;

export type GenerateError =
  | 'ai_consent_required'
  | 'consent_required'
  | 'quota_exceeded'
  | 'busy'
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
      const res = await generateRoutines(choices, {
        ...api(accessToken),
        signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
        // Throttled per visitor, not per web server; never follow a redirect with the secret.
        headers: visitorHeaders(),
        redirect: 'error',
      });
      if (res.status === 200) return { ok: true, program: res.data };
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
      console.error('POST /v1/ai/routine-generations failed', res.status, code);
    } catch (error) {
      console.error('POST /v1/ai/routine-generations failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

const pair = z.object({ id: z.uuid(), mutationId: z.uuid() });
const SaveInput = z
  .object({
    userId: z.uuid(),
    /** The ids the browser chose for this program; the same on every attempt. */
    identity: z.object({ folder: pair, routines: z.array(pair).min(1).max(6) }),
    folderName: z.string().trim().min(1).max(100),
    routines: z.array(RoutineData).min(1).max(6),
  })
  .refine((input) => input.identity.routines.length === input.routines.length, 'one id per routine');

/**
 * Confirms the new folder before saving the routines in order. Safe to repeat with the same identity: what
 * an earlier attempt saved is not saved again. A program the API wouldn't take is not sent (`invalid`); when part of
 * it is rejected anyway, `incomplete` carries the identity for the next attempt, which saves only the rest. When the
 * folder itself doesn't take effect nothing is saved: `folder_conflict` or `not_saved` carries new folder ids.
 */
export const saveProgram = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(async ({ context, data: { userId, identity, folderName, routines } }) => {
    if (!savable(folderName, routines)) return { ok: false as const, error: 'invalid' as const };
    const [folder, ...days] = programMutations(identity, folderName, routines);
    const push = (mutations: SyncMutation[]) =>
      callApi(
        context.session,
        userId,
        'POST /v1/sync/push',
        (o) => syncPush({ mutations } as SyncPushRequest, {}, o),
        200,
        (res) => (res.data as SyncPushResponse).results,
      );
    const folderPush = await push([folder]);
    if (!folderPush.ok) return folderPush;
    const [createdFolder] = folderPush.data;
    if (folderPush.data.length !== 1 || createdFolder?.mutationId !== folder.mutationId)
      return { ok: false as const, error: 'unavailable' as const };
    if (createdFolder.status !== 'applied') {
      return {
        ok: false as const,
        error: folderFailure(createdFolder),
        identity: replaceFolderIdentity(identity),
      };
    }
    // A replay reports the original status with the current record of the logged target.
    const record = createdFolder.record;
    if (record?.entity !== folder.entity || record.id !== folder.entityId || record.deleted)
      return { ok: false as const, error: 'unavailable' as const };

    const pushed = await push(days);
    if (!pushed.ok) return pushed;
    if (!savedAll(pushed.data, days.length)) {
      console.error(
        'POST /v1/sync/push: program not saved',
        pushed.data.map((result) => result.status),
      );
      if (pushed.data.length === days.length)
        return {
          ok: false as const,
          error: 'incomplete' as const,
          identity: retryIdentity(identity, [createdFolder, ...pushed.data]),
        };
      return { ok: false as const, error: 'unavailable' as const };
    }
    return { ok: true as const, data: identity.folder.id };
  });
