import { Body, Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  AI_RECOGNITION_MAX_PHOTO_BYTES,
  type AiRecognition,
  AiRecognitionAnswers,
  AiRecognitionCreate,
  type AiRecognitionUpload,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { STORAGE } from '../../data-export/data-export.controller.js';
import { RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import type { Storage } from '../../storage/storage.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import {
  answerable,
  loadRecognition,
  MEAL_PHOTO_BUCKET,
  MEAL_PHOTO_TYPES,
  mealPhotoPath,
  RECOGNITION_SUBMIT_DEADLINE_MINUTES,
  type RecognitionRow,
  recognitionView,
} from './recognition.js';

/**
 * AI food recognition (task 3.8a, 02-architecture → AI architecture → Nutrition recognition flow). Create one from a
 * description and/or a photo (uploaded through a signed URL, then submitted); the worker writes the items and the
 * clarifying questions, and after the answers the refined items; the client polls. Everything here processes health
 * data and needs the `health_data` consent; queuing a call also needs the AI nutrition consent and quota. The quota
 * is checked under the user's quota lock: while a routine generation holds it, a request is refused with
 * `rate_limited` instead of waiting.
 */
@Controller('ai/nutrition/recognitions')
export class AiRecognitionsController {
  constructor(
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(STORAGE) private readonly storage: Storage | undefined,
  ) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<AiRecognitionUpload> {
    const parsed = AiRecognitionCreate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { text, photo, id } = parsed.data;
    if (photo && this.storage === undefined) throw new ProblemException('storage_unavailable');
    await this.assertConsented(tx);
    // A retry with the client's id: the recognition it already created, without a second call or quota.
    if (id !== undefined) {
      // Wait for a concurrent create of this user's id to commit before looking it up and checking quota.
      await tx.execute(
        sql`select pg_advisory_xact_lock(
              hashtextextended('ai_recognition:' || app.current_user_id()::text || ':' || ${id}::uuid::text, 0)
            )`,
      );
      const existing = await loadRecognition(tx, id);
      if (existing !== undefined) return this.replay(existing, text, photo);
    }
    await this.assertQuota(tx);
    const row = (
      await tx.execute<{ row: RecognitionRow }>(
        sql`insert into app.ai_recognitions as r (id, user_id, status, photo, input_text)
            values (coalesce(${id ?? null}::uuid, gen_random_uuid()), app.current_user_id(),
                    ${photo ? 'awaiting_upload' : 'pending'}, ${photo}, ${text ?? null})
            on conflict (id) do nothing
            returning to_jsonb(r) as row`,
      )
    ).rows[0]?.row;
    // The global id may already belong to another user.
    if (row === undefined) {
      const existing = await loadRecognition(tx, id!);
      if (existing === undefined) throw new ProblemException('already_exists');
      return this.replay(existing, text, photo);
    }
    return this.withUpload(row);
  }

  /** The recognition a retried create made before; a different body under the same id is refused. */
  private async replay(row: RecognitionRow, text: string | undefined, photo: boolean): Promise<AiRecognitionUpload> {
    if (row.photo !== photo || row.input_text !== (text ?? null)) throw new ProblemException('already_exists');
    return this.withUpload(row, true);
  }

  /**
   * The recognition, and a fresh signed upload URL while it awaits its photo. On a replay the photo may be uploaded
   * already, so Storage refuses a new URL for it: then there is none, and the client submits. Without the photo in
   * Storage, a refused URL is an outage worth a retry, never a reason to submit.
   */
  private async withUpload(row: RecognitionRow, replay = false): Promise<AiRecognitionUpload> {
    if (row.status !== 'awaiting_upload') return { recognition: recognitionView(row) };
    const path = mealPhotoPath(row.user_id, row.id);
    const url = await this.storage!.signUpload(MEAL_PHOTO_BUCKET, path).catch(async () => {
      if (replay && (await this.photoUploaded(path))) return undefined;
      throw new ProblemException('storage_unavailable');
    });
    if (url === undefined) return { recognition: recognitionView(row) };
    return {
      recognition: recognitionView(row),
      upload: { url, maxBytes: AI_RECOGNITION_MAX_PHOTO_BYTES, contentTypes: [...MEAL_PHOTO_TYPES] },
    };
  }

  /** Whether the photo is in Storage; false when Storage can't tell. */
  private async photoUploaded(path: string): Promise<boolean> {
    const photo = await this.storage!.open(MEAL_PHOTO_BUCKET, path).catch(() => undefined);
    await photo?.cancel();
    return photo !== undefined;
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<AiRecognition> {
    await assertHealthDataConsent(tx);
    return recognitionView(await this.find(tx, id));
  }

  /**
   * Queues an uploaded photo for recognition. Idempotent: a recognition past `awaiting_upload` is returned as it is.
   * After the submit deadline it fails with `upload_missing`; a photo that never arrived fails in the worker with
   * `photo_missing`.
   */
  @Post(':id/submit')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async submit(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<AiRecognition> {
    await this.assertConsented(tx);
    const row = await this.find(tx, id);
    if (row.status !== 'awaiting_upload') return recognitionView(row);
    const late = sql`created_at <= now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES})`;
    await tx.execute(
      sql`update app.ai_recognitions set status = 'failed', error = 'upload_missing', completed_at = now()
          where id = ${id} and status = 'awaiting_upload' and ${late}`,
    );
    await tx.execute(
      sql`update app.ai_recognitions set status = 'pending', requested_at = clock_timestamp()
          where id = ${id} and status = 'awaiting_upload'`,
    );
    return recognitionView(await this.find(tx, id));
  }

  /**
   * The user's answers to the questions: queues the refinement (one more call). `409 recognition_not_answerable`
   * unless it is `answerable`; after a failed refinement, answering again retries it.
   */
  @Post(':id/answers')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async answer(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<AiRecognition> {
    const parsed = AiRecognitionAnswers.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await this.assertConsented(tx);
    const row = await this.find(tx, id, true);
    if (!answerable(row)) throw new ProblemException('recognition_not_answerable');
    const { answers } = parsed.data;
    const asked = new Set(row.questions!.map((question) => question.id));
    const ids = answers.map((answer) => answer.questionId);
    if (ids.some((questionId) => !asked.has(questionId)) || new Set(ids).size !== ids.length)
      throw new ProblemException('bad_request');
    await this.assertQuota(tx);
    await tx.execute(
      sql`update app.ai_recognitions
          set status = 'pending', answers = ${JSON.stringify(answers)}::jsonb, error = null, completed_at = null,
              claimed_at = null, requested_at = clock_timestamp()
          where id = ${id}`,
    );
    return recognitionView(await this.find(tx, id));
  }

  /** The user's recognition, `404` otherwise; `forUpdate` locks it until the transaction ends. */
  private async find(tx: Transaction, id: string, forUpdate = false): Promise<RecognitionRow> {
    if (forUpdate) await tx.execute(sql`select from app.ai_recognitions where id = ${id} for update`);
    const row = await loadRecognition(tx, id);
    if (row === undefined) throw new ProblemException('not_found');
    return row;
  }

  /** AI configured, and both consents the egress needs. */
  private async assertConsented(tx: Transaction): Promise<void> {
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    await assertHealthDataConsent(tx);
    if (!(await hasActiveConsent(tx, AI_FEATURES.nutrition_recognition.purpose)))
      throw new ProblemException('ai_consent_required');
  }

  private async assertQuota(tx: Transaction): Promise<void> {
    if (!(await tryLockAiQuota(tx))) throw new ProblemException('rate_limited');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
  }
}
