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
    const { text, photo } = parsed.data;
    const { storage } = this;
    if (photo && storage === undefined) throw new ProblemException('storage_unavailable');
    await this.assertCallable(tx);
    const row = (
      await tx.execute<{ row: RecognitionRow }>(
        sql`insert into app.ai_recognitions as r (user_id, status, photo, input_text)
            values (app.current_user_id(), ${photo ? 'awaiting_upload' : 'pending'}, ${photo}, ${text ?? null})
            returning to_jsonb(r) as row`,
      )
    ).rows[0]!.row;
    if (!photo) return { recognition: recognitionView(row) };
    const url = await storage!.signUpload(MEAL_PHOTO_BUCKET, mealPhotoPath(row.user_id, row.id)).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    return {
      recognition: recognitionView(row),
      upload: { url, maxBytes: AI_RECOGNITION_MAX_PHOTO_BYTES, contentTypes: [...MEAL_PHOTO_TYPES] },
    };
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

  private async assertCallable(tx: Transaction): Promise<void> {
    await this.assertConsented(tx);
    await this.assertQuota(tx);
  }
}
