import {
  createNutritionLabelScan,
  type NutritionLabel,
  type NutritionLabelScanUpload,
  readNutritionLabelScan,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { visitorHeaders } from '../api/visitor.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

// Nutrition label scans (#472): the web server holds the session and forwards both calls; the browser uploads the
// photo straight to the single-use signed Storage URL in between. The read waits for the model.

/** The API's one model call of up to 60 s, its checks and a margin. */
const READ_TIMEOUT_MS = 90_000;

export type LabelScanError =
  | 'signed_out'
  | 'account_changed'
  | 'consent_required'
  | 'ai_consent_required'
  | 'quota_exceeded'
  | 'busy'
  | 'not_configured'
  | 'unreadable'
  | 'not_a_photo'
  | 'unavailable';
export type LabelScanOutcome<T> = { ok: true; data: T } | { ok: false; error: LabelScanError };

const UserInput = z.object({ userId: z.uuid() });
const ReadInput = z.object({ userId: z.uuid(), id: z.uuid() });

interface Res {
  readonly status: number;
  readonly data: unknown;
}

async function call<T>(
  session: { accessToken: string } | null,
  userId: string,
  label: string,
  request: (options: ReturnType<typeof api>) => Promise<Res>,
  okStatus: number,
): Promise<LabelScanOutcome<T>> {
  if (session === null) return { ok: false, error: 'signed_out' };
  if (readClaims(session.accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await request(api(session.accessToken));
    if (res.status === okStatus) return { ok: true, data: res.data as T };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    const code = (res.data as { code?: unknown } | null)?.code;
    if (code === 'consent_required') return { ok: false, error: 'consent_required' };
    if (code === 'ai_consent_required') return { ok: false, error: 'ai_consent_required' };
    if (code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
    if (code === 'rate_limited') return { ok: false, error: 'busy' };
    if (code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
    if (code === 'ai_output_invalid') return { ok: false, error: 'unreadable' };
    if (code === 'unsupported_media_type') return { ok: false, error: 'not_a_photo' };
    console.error(`${label} failed`, res.status, code);
  } catch (error) {
    console.error(`${label} failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}

/** Checks the consents and the quota and returns the photo's single-use upload URL. */
export const startLabelScan = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    call<NutritionLabelScanUpload>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/label-scans',
      (options) => createNutritionLabelScan(options),
      201,
    ),
  );

/** Reads the uploaded label (the photo is deleted after). Nothing is saved. */
export const readLabelScan = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReadInput>) => ReadInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    call<NutritionLabel>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/label-scans/{id}/read',
      (options) =>
        readNutritionLabelScan(id, {
          ...options,
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
          // Throttled per visitor, not per web server; never follow a redirect with the secret.
          headers: visitorHeaders(),
          redirect: 'error',
        }),
      200,
    ),
  );
