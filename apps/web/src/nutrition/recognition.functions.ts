import {
  type AiRecognition,
  type AiRecognitionUpload,
  answerAiRecognition,
  createAiRecognition,
  getAiRecognition,
  getDish,
  submitAiRecognition,
  type SyncMutation,
  type SyncUpsertPayload,
  syncPush,
} from '@enduva/api-client';
import {
  AiRecognitionAnswer,
  AiRecognitionCreate,
  DiaryEntryData,
  DiaryMeal,
  DishIngredient,
  RECIPE_MAX_INGREDIENTS,
  SYNC_FEATURES_HEADER,
} from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import type { AuthSession } from '../auth/gotrue.server';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';
import type { Outcome } from '../strength/outcome';
import { callAi } from './ai.server';
import {
  dishMutations,
  recipeKey,
  recognitionEntityId,
  recognitionEntryIds,
  type SaveOutcome,
  saveOutcome,
} from './entry-ids.server';

// AI meal recognition (task 3.8c) over the API of 3.8a: create (with a signed upload URL for a photo), submit the
// uploaded photo, poll while the worker runs, answer the questions. The browser uploads the photo itself. The diary is
// written only when the user confirms, through the sync push with an id per recognised item, so a retry can't log an
// item twice. A recognised dish (#612) is written the same way: the dish, a recipe if asked, and the share eaten.

const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), request: AiRecognitionCreate });
const AnswersInput = IdInput.extend({ answers: z.array(AiRecognitionAnswer).min(1).max(10) });
const SaveInput = IdInput.extend({
  attempt: z.uuid(),
  target: z.object({ date: z.iso.date(), meal: DiaryMeal }),
  entries: z.array(z.object({ itemId: z.string().min(1).max(64), entry: DiaryEntryData })).max(40),
  dishes: z
    .array(
      z.object({
        dishId: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(200),
        fraction: z.number().gt(0).max(1),
        recipe: z.boolean(),
        ingredients: z.array(DishIngredient).min(1).max(RECIPE_MAX_INGREDIENTS),
      }),
    )
    .max(5),
}).refine((input) => input.entries.length + input.dishes.length > 0, { message: 'nothing to save' });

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
          { photo: request.photo, dishes: request.dishes, ...(request.text !== undefined && { text: request.text }) },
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
 * The recognition's dishes already written by an earlier save (maybe one whose answer was lost), as `dish:<id>`: the
 * review locks them, so a reload can't change a dish already in the diary or add an unlinked recipe to it.
 */
async function writtenDishes(
  session: AuthSession | null,
  userId: string,
  recognition: AiRecognition,
): Promise<Outcome<string[]>> {
  const written: string[] = [];
  for (const dish of recognition.dishes ?? []) {
    const dishId = recognitionEntityId(userId, recognition.id, recognition.refined, `dish:${dish.id}`);
    const read = await callApi(
      session,
      userId,
      'GET /v1/dishes/{id}',
      (options) => getDish(dishId, options),
      200,
      () => true,
    );
    if (read.ok) written.push(`dish:${dish.id}`);
    else if (read.error !== 'not_found') return read;
  }
  return { ok: true, data: written };
}

export const getWrittenDishes = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(async ({ context, data: { userId, id } }): Promise<Outcome<string[]>> => {
    const read = await callApi(
      context.session,
      userId,
      'GET /v1/ai/nutrition/recognitions/{id}',
      (options) => getAiRecognition(id, options),
      200,
      (res) => res.data as AiRecognition,
    );
    return read.ok ? writtenDishes(context.session, userId, read.data) : read;
  });

/**
 * Writes the reviewed items' diary entries in one sync push. The recognition is read first with the user's token (the
 * API answers only the user's own), and only its current items are written. The entry ids are derived from the user,
 * the recognition and the item, so an item written before is answered as done instead of logged again.
 *
 * A dish (#612) is written in the same push as its recipe (if asked) and its entry, with ids derived from the dish. A
 * dish written before by another save stays as it is, and a recipe this save created beside it is deleted again, so no
 * save leaves a recipe without its dish.
 */
export const saveRecognitionEntries = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(
    async ({ context, data: { userId, id, attempt, target, entries, dishes } }): Promise<Outcome<SaveOutcome>> => {
      const read = await callApi(
        context.session,
        userId,
        'GET /v1/ai/nutrition/recognitions/{id}',
        (options) => getAiRecognition(id, options),
        200,
        (res) => res.data as AiRecognition,
      );
      if (!read.ok) return read;
      const { refined, items, source } = read.data;
      const current = new Set(items.map((item) => item.id));
      const currentDishes = new Set((read.data.dishes ?? []).map((dish) => dish.id));
      if (
        !entries.every(({ itemId }) => current.has(itemId)) ||
        !dishes.every(({ dishId }) => currentDishes.has(dishId))
      )
        return { ok: false, error: 'conflict' };
      const ids = (key: string) => recognitionEntryIds(userId, id, refined, key, attempt);
      const push = (mutations: readonly SyncMutation[]) =>
        callApi(
          context.session,
          userId,
          'POST /v1/sync/push',
          // The dish link of a dish's diary entry is written only with the `dishes` feature.
          (options) => syncPush({ mutations: [...mutations] }, { [SYNC_FEATURES_HEADER]: 'dishes' }, options),
          200,
          (res) => (res.data as { results: PushResult[] }).results,
        );
      const owned: Owned[] = [
        ...entries.map(({ itemId, entry }) => ({ owner: itemId, key: itemId, entity: 'diary_entry', payload: entry })),
        ...dishes.flatMap((dish) =>
          dishMutations(ids, target, source, dish).map((mutation) => ({ owner: `dish:${dish.dishId}`, ...mutation })),
        ),
      ];
      const pushed = await push(
        owned.map(({ key, entity, payload }) => ({ ...ids(key), entity, op: 'upsert' as const, payload })),
      );
      if (!pushed.ok) return pushed;
      const results = pushed.data;
      // Two saves can both find the dish missing and push. Each mutation commits on its own, so the one whose dish
      // came second may still have created its recipe: that recipe is deleted again, as nothing links it.
      const status = (key: string) => results[owned.findIndex((mutation) => mutation.key === key)];
      const unlinked = dishes.flatMap(({ dishId }) => {
        const recipe = status(recipeKey(dishId));
        return recipe?.status === 'applied' && status(`dish:${dishId}`)?.status !== 'applied'
          ? [
              {
                ...ids(`${recipeKey(dishId)}:unlinked`),
                entityId: ids(recipeKey(dishId)).entityId,
                version: recipe.version,
              },
            ]
          : [];
      });
      if (unlinked.length > 0) {
        const removed = await push(
          unlinked.map(({ entityId, mutationId, version }) => ({
            entityId,
            mutationId,
            entity: 'recipe',
            op: 'delete' as const,
            baseVersion: version ?? 1,
          })),
        );
        if (!removed.ok) return removed;
      }
      return {
        ok: true,
        data: saveOutcome(
          owned.map(({ owner }) => owner),
          results,
        ),
      };
    },
  );

/** One result of a sync push, as far as the save reads it. */
interface PushResult {
  readonly status: string;
  readonly reason?: string | null;
  readonly version?: number | null;
}

/** A push mutation without its ids, and the item (or `dish:<id>`) it belongs to. */
interface Owned {
  readonly owner: string;
  readonly key: string;
  readonly entity: string;
  readonly payload: SyncUpsertPayload;
}
