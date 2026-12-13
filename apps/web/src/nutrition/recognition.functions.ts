import {
  type AiRecognition,
  type AiRecognitionUpload,
  answerAiRecognition,
  createAiRecognition,
  getAiRecognition,
  submitAiRecognition,
  syncPush,
} from '@enduva/api-client';
import { AiRecognitionAnswer, AiRecognitionCreate, DiaryEntryData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';
import type { Outcome } from '../strength/outcome';
import { callAi } from './ai.server';
import { recognitionEntryIds, type SaveOutcome, saveOutcome } from './entry-ids.server';

// AI meal recognition (task 3.8c) over the API of 3.8a: create (with a signed upload URL for a photo), submit the
// uploaded photo, poll while the worker runs, answer the questions. The browser uploads the photo itself. The diary is
// written only when the user confirms, through the sync push with an id per recognised item, so a retry can't log an
// item twice.

const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), request: AiRecognitionCreate });
const AnswersInput = IdInput.extend({ answers: z.array(AiRecognitionAnswer).min(1).max(10) });
const SaveInput = IdInput.extend({
  attempt: z.uuid(),
  entries: z
    .array(z.object({ itemId: z.string().min(1).max(64), entry: DiaryEntryData }))
    .min(1)
    .max(20),
});

export const startRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CreateInput>) => CreateInput.parse(input))
  .handler(({ context, data: { userId, request } }) =>
    callAi<AiRecognitionUpload>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions',
      (options) =>
        createAiRecognition(
          { photo: request.photo, ...(request.text !== undefined && { text: request.text }) },
          options,
        ),
      201,
    ),
  );

export const submitRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions/{id}/submit',
      (options) => submitAiRecognition(id, options),
      202,
    ),
  );

export const getRecognition = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'GET /v1/ai/nutrition/recognitions/{id}',
      (options) => getAiRecognition(id, options),
      200,
    ),
  );

export const answerRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnswersInput>) => AnswersInput.parse(input))
  .handler(({ context, data: { userId, id, answers } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions/{id}/answers',
      (options) => answerAiRecognition(id, { answers }, options),
      202,
    ),
  );

/**
 * Writes the reviewed items' diary entries in one sync push. The recognition is read first with the user's token (the
 * API answers only the user's own), and only its current items are written. The entry ids are derived from the user,
 * the recognition and the item, so an item written before is answered as done instead of logged again.
 */
export const saveRecognitionEntries = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(async ({ context, data: { userId, id, attempt, entries } }): Promise<Outcome<SaveOutcome>> => {
    const read = await callApi(
      context.session,
      userId,
      'GET /v1/ai/nutrition/recognitions/{id}',
      (options) => getAiRecognition(id, options),
      200,
      (res) => res.data as AiRecognition,
    );
    if (!read.ok) return read;
    const { refined, items } = read.data;
    const current = new Set(items.map((item) => item.id));
    if (!entries.every(({ itemId }) => current.has(itemId))) return { ok: false, error: 'conflict' };
    return callApi(
      context.session,
      userId,
      'POST /v1/sync/push',
      (options) =>
        syncPush(
          {
            mutations: entries.map(({ itemId, entry }) => ({
              ...recognitionEntryIds(userId, id, refined, itemId, attempt),
              entity: 'diary_entry',
              op: 'upsert' as const,
              payload: entry,
            })),
          },
          // No sync features: the web reads and writes the dish link through REST, and these are new entries.
          {},
          options,
        ),
      200,
      (res): SaveOutcome =>
        saveOutcome(
          entries.map(({ itemId }) => itemId),
          (res.data as { results: { status: string; reason?: string | null }[] }).results,
        ),
    );
  });
