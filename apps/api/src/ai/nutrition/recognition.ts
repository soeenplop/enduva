// AI food recognition (task 3.8a). `app.ai_recognitions` is both its state and its queue: a `pending` row is a call to
// make, the first one (photo and/or description → items and clarifying questions) while `answers` is null, the
// refinement (first estimate and answers → refined items) once they are set. The worker's `recognizePending` works the
// pending rows through the egress gate (`runPrompt`), which re-checks the account and both consents right before the
// call; a refused call fails the row with `consent_required`. The items are stored with their catalog candidates
// (`matchItems`, task 3.8b), found in the same transaction.
//
// Photo retention: a meal photo (`meal-photos/<user_id>/<id>`) is sent once, without its metadata, in the first call,
// and deleted right after it, whatever the outcome; the refinement doesn't need it. The hourly sweep (`sweepMealPhotos`) removes any photo older
// than `MEAL_PHOTO_RETENTION_HOURS` (an abandoned upload, a failed removal).
import { randomUUID } from 'node:crypto';

import type { AiRecognition, AiRecognitionAnswer, AiRecognitionItem, AiRecognitionQuestion } from '@enduva/contracts';
import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { Storage } from '../../storage/storage.js';
import { aiEgressAllowed } from '../egress.js';
import {
  type ModelItem,
  type ModelQuestion,
  nutritionRecognitionPrompt,
  nutritionRefinementPrompt,
} from '../prompts/nutrition-recognition.js';
import type { PromptImage } from '../prompts/prompt.js';
import { type AiDeps, AiOutputInvalid, runPrompt } from '../run.js';
import { stripImageMetadata } from './image-metadata.js';
import { aiEstimate, matchItems, type UnmatchedItem } from './matching.js';

export const MEAL_PHOTO_BUCKET = 'meal-photos';
/** A photo's object key. UUIDs in canonical lower case, so the export and deletion find them. */
export const mealPhotoPath = (userId: string, recognitionId: string) =>
  `${userId.toLowerCase()}/${recognitionId.toLowerCase()}`;
/** The `Content-Type`s the bucket accepts. */
export const MEAL_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Longest a photo is kept in any case: the signed upload URL lives 2 hours. */
export const MEAL_PHOTO_RETENTION_HOURS = 3;
/** A photo recognition may be submitted until this many minutes after it was created (the URL's lifetime + 15). */
export const RECOGNITION_SUBMIT_DEADLINE_MINUTES = 2 * 60 + 15;

const MAX_ITEMS = 20;
const MAX_QUESTIONS = 3;
const MAX_OPTIONS = 4;
const MAX_GRAMS = 5000;
const JOBS_PER_RUN = 10;

export interface RecognitionDeps extends AiDeps {
  readonly catalog?: Database | undefined;
  /** Where the photos are; without it a photo recognition fails with `internal_error`. */
  readonly storage: Storage | undefined;
}

// Sanitising the model's output ---------------------------------------------------------------------------------------

const clip = (text: string, max: number) => text.trim().slice(0, max);
const nutrient = (value: number | null, max: number) =>
  value === null || !Number.isFinite(value) || value < 0 || value > max ? null : Math.round(value * 10) / 10;

/**
 * The items of a model's answer, repaired: no item without a name or with an amount outside (0, 5000] g, at most 20,
 * names clipped, nutrients outside their range unknown. kJ come from kcal; water is never estimated.
 */
export function recognitionItems(items: readonly ModelItem[]): UnmatchedItem[] {
  return items
    .filter((item) => item.name.trim() !== '' && Number.isFinite(item.grams) && item.grams > 0)
    .slice(0, MAX_ITEMS)
    .map((item) => {
      const grams = Math.min(Math.round(item.grams), MAX_GRAMS) || 1;
      const kcal = nutrient(item.nutrients.energyKcal, 100_000);
      const g = (value: number | null) => nutrient(value, grams);
      return {
        id: randomUUID(),
        name: clip(item.name, 200),
        searchTerm: clip(item.searchTerm, 100) || clip(item.name, 100),
        grams,
        confidence: item.confidence,
        nutrients: {
          energyKcal: kcal,
          energyKj: kcal === null ? null : Math.round(kcal * 4.184),
          protein: g(item.nutrients.protein),
          fat: g(item.nutrients.fat),
          saturatedFat: g(item.nutrients.saturatedFat),
          carbohydrate: g(item.nutrients.carbohydrate),
          sugar: g(item.nutrients.sugar),
          fibre: g(item.nutrients.fibre),
          salt: g(item.nutrients.salt),
          water: null,
          alcohol: g(item.nutrients.alcohol),
        },
      };
    });
}

/** The questions of a model's answer, repaired: at most 3, each with at most 4 suggested answers, ids `q1`… */
export function recognitionQuestions(questions: readonly ModelQuestion[]): AiRecognitionQuestion[] {
  return questions
    .filter((question) => question.text.trim() !== '')
    .slice(0, MAX_QUESTIONS)
    .map((question, index) => ({
      id: `q${index + 1}`,
      text: clip(question.text, 300),
      options: question.options
        .map((option) => clip(option, 100))
        .filter((option) => option !== '')
        .slice(0, MAX_OPTIONS),
    }));
}

// The stored row and its view -----------------------------------------------------------------------------------------

type StoredItem = UnmatchedItem & { readonly matches?: AiRecognitionItem['matches'] };

/** An `app.ai_recognitions` row as `to_jsonb` renders it. */
export interface RecognitionRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: AiRecognition['status'];
  readonly photo: boolean;
  readonly input_text: string | null;
  /** `matches` is missing on items stored before catalog matching (3.8b). */
  readonly items: StoredItem[] | null;
  readonly questions: AiRecognitionQuestion[] | null;
  readonly answers: AiRecognitionAnswer[] | null;
  readonly refined_items: StoredItem[] | null;
  readonly error: AiRecognition['error'];
  readonly locale: 'de' | 'en' | null;
  readonly prompt: string | null;
  readonly model_id: string | null;
  readonly created_at: string;
  readonly requested_at: string;
  readonly completed_at: string | null;
}

/** Whether the user may answer its questions now: a first estimate with questions, not yet refined. */
export const answerable = (row: RecognitionRow): boolean =>
  (row.status === 'ready' || row.status === 'failed') &&
  row.items !== null &&
  (row.questions?.length ?? 0) > 0 &&
  row.refined_items === null &&
  (row.status === 'failed' || row.answers === null);

const iso = (value: string) => new Date(value).toISOString();

export const recognitionView = (row: RecognitionRow): AiRecognition => ({
  id: row.id,
  status: row.status,
  error: row.error,
  source: row.photo ? 'ai_photo' : 'ai_text',
  text: row.input_text,
  items: (row.refined_items ?? row.items ?? []).map((item) => ({
    ...item,
    matches: item.matches ?? [aiEstimate(item)],
  })),
  questions: row.questions ?? [],
  answers: row.answers ?? [],
  refined: row.refined_items !== null,
  answerable: answerable(row),
  locale: row.locale,
  prompt: row.prompt,
  model: row.model_id,
  createdAt: iso(row.created_at),
  completedAt: row.completed_at === null ? null : iso(row.completed_at),
});

/**
 * The transaction user's recognition `id`, if any. Custom-food candidates are checked against the user's live custom
 * foods: one deleted since matching is dropped (an item left without candidates gets the AI estimate in the view).
 */
export async function loadRecognition(tx: Transaction, id: string): Promise<RecognitionRow | undefined> {
  const { rows } = await tx.execute<{ row: RecognitionRow }>(
    sql`select to_jsonb(r) as row from app.ai_recognitions r where r.id = ${id}`,
  );
  const row = rows[0]?.row;
  if (row === undefined) return undefined;
  const refs = [...(row.items ?? []), ...(row.refined_items ?? [])].flatMap((item) =>
    (item.matches ?? []).flatMap((match) => (match.source === 'custom' && match.ref !== null ? [match.ref] : [])),
  );
  if (refs.length === 0) return row;
  const { rows: live } = await tx.execute<{ id: string }>(
    sql`select c.id::text as id from app.custom_foods c
        where c.id::text in (select jsonb_array_elements_text(${JSON.stringify(refs)}::jsonb))
          and c.user_id = app.current_user_id() and c.deleted_at is null`,
  );
  const liveIds = new Set(live.map((food) => food.id));
  const keepLive = (items: StoredItem[] | null) =>
    items?.map(({ matches, ...item }): StoredItem => {
      const live = matches?.filter((match) => match.source !== 'custom' || liveIds.has(match.ref ?? ''));
      return live === undefined || live.length === 0 ? item : { ...item, matches: live };
    }) ?? null;
  return { ...row, items: keepLive(row.items), refined_items: keepLive(row.refined_items) };
}

// The worker job ------------------------------------------------------------------------------------------------------

/** The media type of a JPEG, PNG or WebP image, from its first bytes; `undefined` for anything else. */
export function sniffImage(bytes: Uint8Array): PromptImage['mediaType'] | undefined {
  const starts = (offset: number, ...values: number[]) => values.every((value, i) => bytes[offset + i] === value);
  if (starts(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return undefined;
}

type Outcome = 'ready' | 'failed' | 'gone';
type RecognitionError = NonNullable<AiRecognition['error']>;

/**
 * How long a claim holds: well over a run (the photo's download and the egress transaction, at most 2.5 minutes). A
 * pending call claimed longer ago belongs to a run that stopped, perhaps after sending; it is failed, not sent again.
 */
export const RECOGNITION_CLAIM_LEASE_MINUTES = 10;

/**
 * Works one pending recognition: the first call or the refinement. It is claimed first, so it is sent at most once
 * however many workers try. Before the photo is read, the account and both consents are checked (the gate checks them
 * again right before the call): without them it fails with `consent_required` and the photo is deleted unread. Its
 * metadata is stripped before egress. A transient Storage error releases the claim, so the next run retries it.
 * Returns what became of it; throws (after marking it `failed`, or releasing it) on an unexpected error.
 */
export async function recognize(deps: RecognitionDeps, userId: string, id: string): Promise<Outcome> {
  const job = await withWorkerTx(deps.db, userId, async (tx) => {
    const { rows } = await tx.execute<{ row: RecognitionRow }>(
      sql`update app.ai_recognitions r set claimed_at = now()
          where id = ${id} and status = 'pending' and claimed_at is null returning to_jsonb(r) as row`,
    );
    const row = rows[0]?.row;
    if (row === undefined) {
      await tx.execute(
        sql`update app.ai_recognitions set status = 'failed', error = 'internal_error', completed_at = now()
            where id = ${id} and status = 'pending'
              and claimed_at < now() - make_interval(mins => ${RECOGNITION_CLAIM_LEASE_MINUTES})`,
      );
      return undefined;
    }
    if (!(await aiEgressAllowed(tx, 'nutrition_recognition'))) {
      await tx.execute(
        sql`update app.ai_recognitions set status = 'failed', error = 'consent_required', completed_at = now()
            where id = ${id}`,
      );
      return { row, refused: true as const };
    }
    const { rows: profile } = await tx.execute<{ locale: 'de' | 'en' }>(
      sql`select locale from app.profiles where user_id = app.current_user_id()`,
    );
    return { row, refused: false as const, locale: profile[0]!.locale };
  });
  if (job === undefined) return 'gone';
  const { row } = job;
  const refining = row.answers !== null;
  const photoPath = mealPhotoPath(row.user_id, row.id);
  // The request is still the one claimed: an answer round queued since is left alone.
  const same = sql`id = ${id} and status = 'pending' and requested_at = ${row.requested_at}::timestamptz`;
  const write = (query: ReturnType<typeof sql>) => withWorkerTx(deps.db, userId, (tx) => tx.execute(query));
  const fail = (error: RecognitionError) =>
    write(sql`update app.ai_recognitions set status = 'failed', error = ${error}, completed_at = now() where ${same}`);

  // The photo goes after this run, whatever its outcome, unless a transient error leaves it for the retry.
  let removePhoto = !refining && row.photo;
  try {
    if (job.refused) return 'failed';
    const { locale } = job;
    let photo: PromptImage | null = null;
    if (!refining && row.photo) {
      if (deps.storage === undefined) {
        await fail('internal_error');
        return 'failed';
      }
      let bytes: Uint8Array | undefined;
      try {
        bytes = await deps.storage.download(MEAL_PHOTO_BUCKET, photoPath);
      } catch (error) {
        removePhoto = false;
        await write(sql`update app.ai_recognitions set claimed_at = null where ${same}`);
        throw error;
      }
      if (bytes === undefined) {
        await fail('photo_missing');
        return 'failed';
      }
      const mediaType = sniffImage(bytes);
      const stripped = mediaType === undefined ? undefined : stripImageMetadata(bytes, mediaType);
      if (mediaType === undefined || stripped === undefined) {
        await fail('invalid_photo');
        return 'failed';
      }
      photo = { data: stripped, mediaType };
    }
    try {
      if (!refining) {
        const outcome = await runPrompt(deps, nutritionRecognitionPrompt, {
          userId,
          input: { text: row.input_text, photo },
          locale,
        });
        if (outcome.status !== 'done') {
          await fail('consent_required');
          return 'failed';
        }
        const items = recognitionItems(outcome.output.items);
        await withWorkerTx(deps.db, userId, async (tx) => {
          const matched = await matchItems(tx, items, locale, deps.catalog);
          await tx.execute(sql`update app.ai_recognitions
              set status = 'ready', error = null, items = ${JSON.stringify(matched)}::jsonb,
                  questions = ${JSON.stringify(recognitionQuestions(outcome.output.questions))}::jsonb,
                  locale = ${locale}, prompt = ${outcome.prompt}, model_id = ${outcome.modelId}, completed_at = now()
              where ${same}`);
        });
        return 'ready';
      }
      const questions = new Map((row.questions ?? []).map((question) => [question.id, question.text]));
      const outcome = await runPrompt(deps, nutritionRefinementPrompt, {
        userId,
        input: {
          text: row.input_text,
          items: (row.items ?? []).map(({ name, grams }) => ({ name, grams })),
          answers: (row.answers ?? []).flatMap(({ questionId, answer }) => {
            const question = questions.get(questionId);
            return question === undefined ? [] : [{ question, answer }];
          }),
        },
        locale,
      });
      if (outcome.status !== 'done') {
        await fail('consent_required');
        return 'failed';
      }
      const items = recognitionItems(outcome.output.items);
      await withWorkerTx(deps.db, userId, async (tx) => {
        const matched = await matchItems(tx, items, locale, deps.catalog);
        await tx.execute(sql`update app.ai_recognitions
            set status = 'ready', error = null, refined_items = ${JSON.stringify(matched)}::jsonb,
                locale = ${locale}, prompt = ${outcome.prompt}, model_id = ${outcome.modelId}, completed_at = now()
            where ${same}`);
      });
      return 'ready';
    } catch (error) {
      await fail(error instanceof AiOutputInvalid ? 'output_invalid' : 'internal_error');
      if (error instanceof AiOutputInvalid) return 'failed';
      throw error;
    }
  } finally {
    // Sent once at most. A failed removal is left to the sweep.
    if (removePhoto && deps.storage !== undefined)
      await deps.storage.remove(MEAL_PHOTO_BUCKET, [photoPath]).catch(() => undefined);
  }
}

/**
 * The worker job: works the oldest pending recognitions that no run holds, one at a time (and fails those whose run
 * stopped). A failure is reported and doesn't stop the others. Returns the number worked.
 */
export async function recognizePending(deps: RecognitionDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ id: string; user_id: string }>(
      sql`select id, user_id from app.ai_recognitions
          where status = 'pending' and (claimed_at is null
            or claimed_at < now() - make_interval(mins => ${RECOGNITION_CLAIM_LEASE_MINUTES}))
          order by requested_at limit ${JOBS_PER_RUN}`,
    );
    return rows;
  });
  for (const row of pending) {
    try {
      await recognize(deps, row.user_id, row.id);
    } catch (error) {
      report(error);
    }
  }
  return pending.length;
}

/** Removes every meal photo older than `MEAL_PHOTO_RETENTION_HOURS`. Returns how many. */
export async function sweepMealPhotos(storage: Storage, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - MEAL_PHOTO_RETENTION_HOURS * 3_600_000;
  const stale = (await storage.listAll(MEAL_PHOTO_BUCKET))
    .filter((object) => object.updatedAt.getTime() < cutoff)
    .map((object) => object.path);
  if (stale.length > 0) await storage.remove(MEAL_PHOTO_BUCKET, stale);
  return stale.length;
}
