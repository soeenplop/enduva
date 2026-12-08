import {
  createNutritionLabelScan,
  type NutritionLabel,
  type NutritionLabelScanUpload,
  readNutritionLabelScan,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { visitorHeaders } from '../api/visitor.server';
import { sessionMiddleware } from '../auth/middleware';
import { callAi } from './ai.server';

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

/** Checks the consents and the quota and returns the photo's single-use upload URL. */
export const startLabelScan = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callAi<NutritionLabelScanUpload>(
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
    callAi<NutritionLabel>(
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
