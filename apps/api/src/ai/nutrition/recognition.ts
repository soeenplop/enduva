// AI food recognition (task 3.8a). `app.ai_recognitions` is both its state and its queue: a `pending` row is a call to
// make, the first one (photo and/or description → items and clarifying questions) while `answers` is null, the
// refinement (first estimate and answers → refined items) once they are set. The worker's `recognizePending` works the
// pending rows through the egress gate (`runPrompt`), which re-checks the account and both consents right before the
// call; a refused call fails the row with `consent_required`. The items are stored with their catalog candidates
// (`matchItems`, task 3.8b), found in the same transaction.
//
// Photo retention: a meal photo (`meal-photos/<user_id>/<id>`) is uploaded through a short-lived API upload link,
// sent once without its metadata in the first call, and deleted right after it, whatever the outcome; the refinement
// doesn't need it. The sweep (`sweepMealPhotos`, every `MEAL_PHOTO_SWEEP_INTERVAL_MINUTES`) removes any recognition
// photo whose recognition is no longer awaiting a photo or its first call (or whose account is deleted/deleting), and
// any other object older than `MEAL_PHOTO_RETENTION_HOURS` (label scans never read, unknown paths). A queued first
// call keeps its photo through a short worker outage, but only up to `MEAL_PHOTO_RETENTION_HOURS` after the
// recognition was created: then it fails with `photo_missing` and the photo goes, so the policy's 4 hours hold (#590).
//
// Dishes (#612): the model groups a dish's ingredients. A recognition created with `dishes` stores the groups
// (`dishes`, `refined_dishes`) over its flat items; one created without (older builds) gets each dish as one item, the
// eaten share of the whole, so its shape stays what those builds decode.
import { randomUUID } from 'node:crypto';

import {
  AI_RECOGNITION_MAX_DISHES,
  type AiRecognition,
  type AiRecognitionAnswer,
  type AiRecognitionDish,
  type AiRecognitionItem,
  type AiRecognitionQuestion,
} from '@enduva/contracts';
import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { isAccountActive } from '../../account-deletion/purge.js';
import type { Storage } from '../../storage/storage.js';
import { aiEgressAllowed } from '../egress.js';
import {
  type ModelDish,
  type ModelItem,
  type ModelQuestion,
  nutritionRecognitionPrompt,
  type RefinementInput,
  nutritionRefinementPrompt,
} from '../prompts/nutrition-recognition.js';
import type { PromptImage } from '../prompts/prompt.js';
import { type AiDeps, AiOutputInvalid, runPrompt } from '../run.js';
import { stripImageMetadata } from './image-metadata.js';
import { aiEstimate, matchItems, type UnmatchedItem } from './matching.js';
import { MEAL_PHOTO_UPLOAD_TTL_MINUTES, RECOGNITION_SUBMIT_DEADLINE_MINUTES } from './upload-token.js';

export { MEAL_PHOTO_UPLOAD_TTL_MINUTES, RECOGNITION_SUBMIT_DEADLINE_MINUTES };

export const MEAL_PHOTO_BUCKET = 'meal-photos';
/** A photo's object key. UUIDs in canonical lower case, so the export and deletion find them. */
export const mealPhotoPath = (userId: string, recognitionId: string) =>
  `${userId.toLowerCase()}/${recognitionId.toLowerCase()}`;
/** The `Content-Type`s the bucket accepts. */
export const MEAL_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Longest any object in `meal-photos` is kept (label scans still use 2-hour Storage upload URLs). */
export const MEAL_PHOTO_RETENTION_HOURS = 3;
/**
 * How often the worker runs `sweepMealPhotos` (#590). Short, because it is also what reconciles a Storage write that
 * finished after the API aborted its upload: such a photo can land after its recognition finished or failed, after a
 * consent withdrawal removed it, or after the account was deleted, and only the sweep removes it then.
 */
export const MEAL_PHOTO_SWEEP_INTERVAL_MINUTES = 5;

const MAX_ITEMS = 40;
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

/**
 * A share eaten, repaired: in (0, 1], kept as it is but at four decimals (a share's precision in the diary), at
 * least 0.0001; anything else is not said (`null`).
 */
const eatenFraction = (value: number | null) =>
  value === null || !Number.isFinite(value) || value <= 0 || value > 1
    ? null
    : Math.max(Math.round(value * 10_000) / 10_000, 0.0001);

const CONFIDENCE_ORDER = ['low', 'medium', 'high'] as const;

/**
 * A dish as one item, for clients that don't read dishes: its ingredients, repaired as the grouped result's are,
 * summed and times the share eaten.
 */
function dishAsItem(dish: ModelDish): ModelItem | undefined {
  const ingredients = recognitionItems(dish.ingredients);
  if (ingredients.length === 0) return undefined;
  const share = eatenFraction(dish.eatenFraction) ?? 1;
  const sum = (key: keyof ModelItem['nutrients']) => {
    const known = ingredients.flatMap((item) => (item.nutrients[key] === null ? [] : [item.nutrients[key]]));
    return known.length === 0 ? null : known.reduce((a, b) => a + b, 0) * share;
  };
  return {
    name: dish.name,
    searchTerm: dish.searchTerm,
    grams: ingredients.reduce((total, item) => total + item.grams, 0) * share,
    confidence: CONFIDENCE_ORDER[Math.min(...ingredients.map((item) => CONFIDENCE_ORDER.indexOf(item.confidence)))]!,
    nutrients: {
      energyKcal: sum('energyKcal'),
      protein: sum('protein'),
      fat: sum('fat'),
      saturatedFat: sum('saturatedFat'),
      carbohydrate: sum('carbohydrate'),
      sugar: sum('sugar'),
      fibre: sum('fibre'),
      salt: sum('salt'),
      alcohol: sum('alcohol'),
    },
  };
}

/** A recognition's dishes as stored: groups of its items. */
export type RecognitionDish = AiRecognitionDish;

export interface RecognitionResult {
  readonly items: UnmatchedItem[];
  /** `null` for a recognition created without `dishes`. */
  readonly dishes: RecognitionDish[] | null;
}

/**
 * The items and dishes of a model's answer, repaired. With `withDishes`, each dish (at most 5, with a name and at
 * least one valid ingredient) groups its ingredients, which come first in `items`, then the plain items, at most 40 in
 * all. Without it, each dish becomes one item (`dishAsItem`) before the plain ones, as before dishes existed.
 */
export function recognitionResult(
  output: { readonly dishes: readonly ModelDish[]; readonly items: readonly ModelItem[] },
  withDishes: boolean,
): RecognitionResult {
  if (!withDishes) {
    const collapsed = output.dishes.flatMap((dish) => {
      const item = dishAsItem(dish);
      return item === undefined ? [] : [item];
    });
    return { items: recognitionItems([...collapsed, ...output.items]), dishes: null };
  }
  const items: UnmatchedItem[] = [];
  const dishes: RecognitionDish[] = [];
  for (const dish of output.dishes) {
    if (dishes.length === AI_RECOGNITION_MAX_DISHES) break;
    const ingredients = recognitionItems(dish.ingredients).slice(0, MAX_ITEMS - items.length);
    if (dish.name.trim() === '' || ingredients.length === 0) continue;
    items.push(...ingredients);
    dishes.push({
      id: randomUUID(),
      name: clip(dish.name, 200),
      eatenFraction: eatenFraction(dish.eatenFraction),
      itemIds: ingredients.map((item) => item.id),
    });
  }
  items.push(...recognitionItems(output.items).slice(0, MAX_ITEMS - items.length));
  return { items, dishes };
}

/**
 * The first estimate as the refinement sees it: the dishes with their ingredients' names and grams, and the other
 * items. Built from the grouped result and stored for every recognition, so a client that gets each dish as one item
 * still has its ingredients refined, not re-estimated.
 */
export function refinementEstimate(grouped: RecognitionResult): Pick<RefinementInput, 'dishes' | 'items'> {
  const brief = ({ name, grams }: UnmatchedItem) => ({ name, grams });
  const byId = new Map(grouped.items.map((item) => [item.id, item]));
  const dishes = grouped.dishes ?? [];
  const inDish = new Set(dishes.flatMap((dish) => dish.itemIds));
  return {
    dishes: dishes.map((dish) => ({
      name: dish.name,
      eatenFraction: dish.eatenFraction,
      ingredients: dish.itemIds.flatMap((id) => {
        const item = byId.get(id);
        return item === undefined ? [] : [brief(item)];
      }),
    })),
    items: grouped.items.filter((item) => !inDish.has(item.id)).map(brief),
  };
}

/** The questions of a model's answer, repaired: at most 3, each with at most 4 suggested answers, ids `q1`… */
export function recognitionQuestions(
  questions: readonly ModelQuestion[],
  hasPortionPicker: boolean,
): AiRecognitionQuestion[] {
  return questions
    .filter((question) => question.text.trim() !== '' && !(hasPortionPicker && question.scope === 'eaten_share'))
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
  /** The first estimate's dishes; `null` for a recognition created without `dishes` (then never set). */
  readonly dishes: RecognitionDish[] | null;
  /** The refined estimate's dishes, set with `refined_items` when `dishes` is set. */
  readonly refined_dishes: RecognitionDish[] | null;
  /** The first estimate as the refinement sees it (`refinementEstimate`); missing on rows from before dishes. */
  readonly estimate?: Pick<RefinementInput, 'dishes' | 'items'> | null;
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
  ...(row.dishes === null ? {} : { dishes: row.refined_items === null ? row.dishes : (row.refined_dishes ?? []) }),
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
  const withDishes = row.dishes !== null;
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
          input: { text: row.input_text, photo, withDishes },
          locale,
        });
        if (outcome.status !== 'done') {
          await fail('consent_required');
          return 'failed';
        }
        const grouped = recognitionResult(outcome.output, true);
        const { items, dishes } = withDishes ? grouped : recognitionResult(outcome.output, false);
        await withWorkerTx(deps.db, userId, async (tx) => {
          const matched = await matchItems(tx, items, locale, deps.catalog);
          await tx.execute(sql`update app.ai_recognitions
              set status = 'ready', error = null, items = ${JSON.stringify(matched)}::jsonb,
                  dishes = ${dishes === null ? null : JSON.stringify(dishes)}::jsonb,
                  estimate = ${JSON.stringify(refinementEstimate(grouped))}::jsonb,
                  questions = ${JSON.stringify(recognitionQuestions(outcome.output.questions, !!dishes?.length))}::jsonb,
                  locale = ${locale}, prompt = ${outcome.prompt}, model_id = ${outcome.modelId}, completed_at = now()
              where ${same}`);
        });
        return 'ready';
      }
      const questions = new Map((row.questions ?? []).map((question) => [question.id, question.text]));
      const estimate = row.estimate ?? refinementEstimate({ items: row.items ?? [], dishes: row.dishes ?? [] });
      const outcome = await runPrompt(deps, nutritionRefinementPrompt, {
        userId,
        input: {
          text: row.input_text,
          ...estimate,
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
      const { items, dishes } = recognitionResult(outcome.output, withDishes);
      await withWorkerTx(deps.db, userId, async (tx) => {
        const matched = await matchItems(tx, items, locale, deps.catalog);
        await tx.execute(sql`update app.ai_recognitions
            set status = 'ready', error = null, refined_items = ${JSON.stringify(matched)}::jsonb,
                refined_dishes = ${dishes === null ? null : JSON.stringify(dishes)}::jsonb,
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

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RECOGNITION_PHOTO_PATH = new RegExp(`^(${UUID_PATTERN})/(${UUID_PATTERN})$`);
const LABEL_PHOTO_PATH = new RegExp(`^(${UUID_PATTERN})/labels/(${UUID_PATTERN})$`);
/** Grace period before an unknown path in `meal-photos` is removed. */
const UNKNOWN_PHOTO_GRACE_MS = 10 * 60 * 1000;

/**
 * The advisory lock a label read holds while it reads its photo (`label-scans.controller.ts`); the sweep removes a
 * label photo only while it holds this lock itself, so it never deletes one a read has accepted.
 */
export const labelScanLock = (userId: string, scanId: string) =>
  sql`hashtextextended('nutrition_label_scan:' || ${userId}::uuid::text || ':' || ${scanId}::uuid::text, 0)`;

/**
 * Removes meal photos that should no longer be in `meal-photos`:
 * - any recognition photo (`<user_id>/<id>`) whose recognition is no longer awaiting its photo or first call (`ready`,
 *   `failed`, refining, past the submit deadline, missing, or whose account is deleted/deleting). A first call still
 *   queued `MEAL_PHOTO_RETENTION_HOURS` after its recognition was created (a worker outage or backlog) is failed with
 *   `photo_missing` first and its photo removed, so no photo outlives the privacy policy's promise (#590),
 * - any label photo (`<user_id>/labels/<id>`) older than `MEAL_PHOTO_RETENTION_HOURS`, or whose account is deleted
 *   or pending deletion, unless a read holds it (`labelScanLock`): the next run takes it,
 * - any unknown path older than `UNKNOWN_PHOTO_GRACE_MS`.
 *
 * Each user's rows are checked, and their photos removed, in a worker transaction for that user (`own_rows`). A
 * recognition still `awaiting_upload` past the submit deadline is failed with `upload_missing` there first, under its
 * row lock, so a submit that holds the row finishes first and one that comes later finds it failed: the sweep never
 * removes a photo a submit has just queued. An over-age first call claimed by a run within its lease is left to that
 * run, which deletes the photo itself; the claim fails it once the sweep did. A user whose check or removal fails
 * (one batched Storage call per user) goes to `onUserError` and is retried on the next run; the sweep goes on with the
 * next user, so one failure never holds back everyone else's photos. Returns how many were removed.
 */
export async function sweepMealPhotos(
  db: Database,
  storage: Storage,
  onUserError: (userId: string, error: unknown) => void,
  now = new Date(),
): Promise<number> {
  const retentionCutoff = now.getTime() - MEAL_PHOTO_RETENTION_HOURS * 3_600_000;
  const unknownCutoff = now.getTime() - UNKNOWN_PHOTO_GRACE_MS;
  const stale: string[] = [];
  type Label = { path: string; id: string; old: boolean };
  const byUser = new Map<string, { recognitions: { path: string; id: string }[]; labels: Label[] }>();
  const userEntry = (userId: string) => {
    let entry = byUser.get(userId);
    if (entry === undefined) {
      entry = { recognitions: [], labels: [] };
      byUser.set(userId, entry);
    }
    return entry;
  };
  for (const { path, updatedAt } of await storage.listAll(MEAL_PHOTO_BUCKET)) {
    const recognition = RECOGNITION_PHOTO_PATH.exec(path);
    const label = LABEL_PHOTO_PATH.exec(path);
    if (recognition !== null) userEntry(recognition[1]!).recognitions.push({ path, id: recognition[2]! });
    else if (label !== null)
      userEntry(label[1]!).labels.push({ path, id: label[2]!, old: updatedAt.getTime() < retentionCutoff });
    else if (updatedAt.getTime() < unknownCutoff) stale.push(path);
  }
  let removed = 0;
  for (const [userId, { recognitions, labels }] of byUser) {
    try {
      removed += await sweepUser(userId, recognitions, labels);
    } catch (error) {
      onUserError(userId, error);
    }
  }
  if (stale.length > 0) await storage.remove(MEAL_PHOTO_BUCKET, stale);
  return removed + stale.length;

  function sweepUser(userId: string, recognitions: { path: string; id: string }[], labels: Label[]) {
    return withWorkerTx(db, userId, async (tx) => {
      const active = await isAccountActive(tx);
      const remove: string[] = [];
      if (!active) remove.push(...recognitions.map((r) => r.path));
      else if (recognitions.length > 0) {
        const ids = `{${recognitions.map((r) => r.id).join(',')}}`;
        // Waits for a submit or an upload holding the row; the row it then sees decides.
        await tx.execute(
          sql`update app.ai_recognitions set status = 'failed', error = 'upload_missing', completed_at = now()
              where id = any(${ids}::uuid[]) and status = 'awaiting_upload'
                and created_at <= clock_timestamp() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES})`,
        );
        // A first call still queued at the retention limit won't get its photo; one a run holds is left to it.
        await tx.execute(
          sql`update app.ai_recognitions set status = 'failed', error = 'photo_missing', completed_at = now()
              where id = any(${ids}::uuid[]) and status = 'pending' and answers is null and photo
                and created_at <= clock_timestamp() - make_interval(hours => ${MEAL_PHOTO_RETENTION_HOURS})
                and (claimed_at is null
                  or claimed_at < clock_timestamp() - make_interval(mins => ${RECOGNITION_CLAIM_LEASE_MINUTES}))`,
        );
        const { rows } = await tx.execute<{ id: string }>(
          sql`select id from app.ai_recognitions
              where id = any(${ids}::uuid[]) and photo
                and (status = 'awaiting_upload' or status = 'pending' and answers is null)`,
        );
        const kept = new Set(rows.map((row) => row.id));
        for (const r of recognitions) if (!kept.has(r.id)) remove.push(r.path);
      }
      for (const label of labels) {
        if (active && !label.old) continue;
        const { rows } = await tx.execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(${labelScanLock(userId, label.id)}) as locked`,
        );
        if (rows[0]!.locked) remove.push(label.path);
      }
      // Still holding the rows and the label locks, so no read or submit takes a photo while it goes.
      if (remove.length > 0) await storage.remove(MEAL_PHOTO_BUCKET, remove);
      return remove.length;
    });
  }
}
