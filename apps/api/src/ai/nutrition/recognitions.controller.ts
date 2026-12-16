import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  AI_RECOGNITION_MAX_PHOTO_BYTES,
  type AiRecognition,
  AiRecognitionAnswers,
  AiRecognitionCreate,
  type AiRecognitionUpload,
} from '@enduva/contracts';
import { type Database, type Transaction, withUserTx } from '@enduva/db';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';

import { lockAccountStatus } from '../../account-deletion/purge.js';
import { readBody } from '../../activities/streams.js';
import { assertActiveAccount } from '../../auth/account-status.js';
import { Public } from '../../auth/auth.guard.js';
import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { STORAGE } from '../../data-export/data-export.controller.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import { type Storage, StorageError } from '../../storage/storage.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { AI_API_PUBLIC_URL, AI_DAILY_QUOTA, AI_MODELS, MEAL_PHOTO_UPLOAD_KEY } from '../tokens.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import { assertAiSwitchedOn } from '../egress.js';
import {
  answerable,
  loadRecognition,
  MEAL_PHOTO_BUCKET,
  MEAL_PHOTO_TYPES,
  mealPhotoPath,
  type RecognitionRow,
  recognitionView,
} from './recognition.js';
import {
  MEAL_PHOTO_UPLOAD_TTL_MINUTES,
  mealPhotoUploadUrl,
  RECOGNITION_SUBMIT_DEADLINE_MINUTES,
  signMealPhotoUploadToken,
  verifyMealPhotoUploadToken,
} from './upload-token.js';

/** How long a client may take to send a meal photo. */
const MEAL_PHOTO_UPLOAD_TIMEOUT_MS = 60_000;
/** Longest a photo upload transaction may run, lock waits and the Storage write included. */
const MEAL_PHOTO_UPLOAD_TX_TIMEOUT_MS = 60_000;
/** Kept free at the end of the transaction budget, so the Storage request is aborted before the locks are released. */
const MEAL_PHOTO_UPLOAD_TX_MARGIN_MS = 5_000;
/** The shortest Storage write worth starting; with less budget left the upload answers `503` and the client retries. */
const MEAL_PHOTO_UPLOAD_MIN_WRITE_MS = 10_000;
/** Storage's usual request timeout, the longest write budget. */
const MEAL_PHOTO_UPLOAD_MAX_WRITE_MS = 30_000;

/**
 * AI food recognition (task 3.8a, 02-architecture → AI architecture → Nutrition recognition flow). Create one from a
 * description and/or a photo (uploaded through a short-lived signed API upload link, then submitted); the worker
 * writes the items (grouped into dishes for a client that asks for them) and the clarifying questions, and after the
 * answers the refined items; the client polls. Everything here processes health data and needs the `health_data`
 * consent; queuing a call also needs the AI nutrition consent and quota. The quota is checked under the user's quota
 * lock: while a routine generation holds it, a request is refused with `rate_limited` instead of waiting.
 */
@Controller('ai/nutrition/recognitions')
export class AiRecognitionsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(STORAGE) private readonly storage: Storage | undefined,
    @Inject(AI_API_PUBLIC_URL) private readonly apiPublicUrl: string,
    @Inject(MEAL_PHOTO_UPLOAD_KEY) private readonly uploadKey: Buffer,
  ) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(
    @RequestTx() tx: Transaction,
    @Req() request: IdentifiedRequest,
    @Body() body: unknown,
  ): Promise<AiRecognitionUpload> {
    const parsed = AiRecognitionCreate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { text, photo, id, dishes } = parsed.data;
    if (photo && this.storage === undefined) throw new ProblemException('storage_unavailable');
    const sessionId = typeof request.claims?.['session_id'] === 'string' ? request.claims['session_id'] : undefined;
    if (photo && sessionId === undefined) throw new ProblemException('unauthorized');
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
      if (existing !== undefined) return this.replay(tx, existing, { text, photo, dishes }, sessionId);
    }
    await this.assertQuota(tx);
    const row = (
      await tx.execute<{ row: RecognitionRow }>(
        sql`insert into app.ai_recognitions as r (id, user_id, status, photo, input_text, dishes)
            values (coalesce(${id ?? null}::uuid, gen_random_uuid()), app.current_user_id(),
                    ${photo ? 'awaiting_upload' : 'pending'}, ${photo}, ${text ?? null},
                    ${dishes ? '[]' : null}::jsonb)
            on conflict (id) do nothing
            returning to_jsonb(r) as row`,
      )
    ).rows[0]?.row;
    // The global id may already belong to another user.
    if (row === undefined) {
      const existing = await loadRecognition(tx, id!);
      if (existing === undefined) throw new ProblemException('already_exists');
      return this.replay(tx, existing, { text, photo, dishes }, sessionId);
    }
    return this.withUpload(row, sessionId);
  }

  /** The recognition a retried create made before; a different body under the same id is refused. */
  private async replay(
    tx: Transaction,
    row: RecognitionRow,
    body: { text: string | undefined; photo: boolean; dishes: boolean },
    sessionId: string | undefined,
  ): Promise<AiRecognitionUpload> {
    if (row.photo !== body.photo || row.input_text !== (body.text ?? null) || (row.dishes !== null) !== body.dishes)
      throw new ProblemException('already_exists');
    if (row.status === 'awaiting_upload') {
      const { rows } = await tx.execute<{ row: RecognitionRow }>(
        sql`update app.ai_recognitions as r set status = 'failed', error = 'upload_missing', completed_at = now()
            where r.id = ${row.id} and r.status = 'awaiting_upload'
              and r.created_at <= now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES})
            returning to_jsonb(r) as row`,
      );
      if (rows[0]?.row !== undefined) return { recognition: recognitionView(rows[0].row) };
    }
    return this.withUpload(row, sessionId, true);
  }

  /**
   * The recognition, and a short-lived signed API upload URL while it awaits its photo. On a replay the photo may be
   * uploaded already: then there is no URL and the client submits. If Storage can't be reached to check, answer
   * `503 storage_unavailable` so the client retries rather than submitting without a photo.
   */
  private async withUpload(
    row: RecognitionRow,
    sessionId: string | undefined,
    replay = false,
  ): Promise<AiRecognitionUpload> {
    if (row.status !== 'awaiting_upload') return { recognition: recognitionView(row) };
    if (replay && (await this.photoUploaded(mealPhotoPath(row.user_id, row.id))))
      return { recognition: recognitionView(row) };
    const nowMs = Date.now();
    const deadlineMs = new Date(row.created_at).getTime() + RECOGNITION_SUBMIT_DEADLINE_MINUTES * 60_000;
    const expiresAt = Math.min(
      Math.floor((nowMs + MEAL_PHOTO_UPLOAD_TTL_MINUTES * 60_000) / 1000),
      Math.floor(deadlineMs / 1000),
    );
    if (sessionId === undefined || expiresAt * 1000 <= nowMs) return { recognition: recognitionView(row) };
    const token = signMealPhotoUploadToken(this.uploadKey, {
      userId: row.user_id,
      sessionId,
      recognitionId: row.id,
      expiresAt,
    });
    const url = mealPhotoUploadUrl(this.apiPublicUrl, row.id, token);
    return {
      recognition: recognitionView(row),
      upload: { url, maxBytes: AI_RECOGNITION_MAX_PHOTO_BYTES, contentTypes: [...MEAL_PHOTO_TYPES] },
    };
  }

  /** Whether the photo is already in Storage; `503 storage_unavailable` when Storage can't be reached. */
  private async photoUploaded(path: string): Promise<boolean> {
    let photo: ReadableStream<Uint8Array> | undefined;
    try {
      photo = await this.storage!.open(MEAL_PHOTO_BUCKET, path);
    } catch {
      throw new ProblemException('storage_unavailable');
    }
    await photo?.cancel();
    return photo !== undefined;
  }

  /**
   * Receives a meal photo through its short-lived signed upload URL (`#479`). Authenticated by the HMAC token in
   * `?token=…` (no bearer header or cookies). Reads the body before touching the database, then verifies the session,
   * account status, both consents and that the recognition is still `awaiting_upload` within its submit deadline
   * before storing the photo once (`x-upsert: false`). Holds `lockAccountStatus('shared')`, consent row locks and
   * `for update` on the recognition row through the write so deletion, withdrawal and submit serialize cleanly. The
   * token expiry and the submit deadline are checked again with the current time once the locks are held, and the
   * Storage request gets only what is left of the transaction budget, so it ends before the locks are released.
   */
  @Public()
  @Put(':id/photo')
  @OwnTransactions()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async uploadPhoto(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('token') token: unknown,
    @Req() request: IdentifiedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    if (typeof token !== 'string') throw new ProblemException('unauthorized');
    const verified = verifyMealPhotoUploadToken(this.uploadKey, token, id);
    if (verified === undefined) throw new ProblemException('unauthorized');
    const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (contentType === undefined || !(MEAL_PHOTO_TYPES as readonly string[]).includes(contentType))
      throw new ProblemException('unsupported_media_type');
    const body = await readBody(request, AI_RECOGNITION_MAX_PHOTO_BYTES, MEAL_PHOTO_UPLOAD_TIMEOUT_MS, () =>
      response.setHeader('Connection', 'close'),
    );
    if (body.byteLength === 0) throw new ProblemException('bad_request');
    const { storage } = this;
    if (storage === undefined) throw new ProblemException('storage_unavailable');

    const claims = { sub: verified.userId, role: 'authenticated' as const, session_id: verified.sessionId };
    await withUserTx(this.db, claims, async (tx) => {
      const startedMs = Date.now();
      await tx.execute(sql`select set_config('transaction_timeout', ${`${MEAL_PHOTO_UPLOAD_TX_TIMEOUT_MS}ms`}, true)`);
      // Match the egress lock order: account status (shared), then consents (`for share`), then the recognition row.
      await lockAccountStatus(tx, 'shared');
      // No access token on this route, so no Auth verdict: the local checks only (see assertActiveAccount).
      await assertActiveAccount(tx, claims, 'local');
      await this.assertConsented(tx);
      const { rows } = await tx.execute<{ status: string; photo: boolean; created_at: string }>(
        sql`select status, photo, created_at from app.ai_recognitions where id = ${id} for update`,
      );
      const row = rows[0];
      if (row === undefined) throw new ProblemException('not_found');
      if (!row.photo || row.status !== 'awaiting_upload') throw new ProblemException('already_exists');
      // Waiting for the body or the locks may have crossed the token's expiry or the submit deadline.
      const nowMs = Date.now();
      const deadlineMs = new Date(row.created_at).getTime() + RECOGNITION_SUBMIT_DEADLINE_MINUTES * 60_000;
      if (nowMs >= verified.expiresAt * 1000 || nowMs >= deadlineMs) throw new ProblemException('unauthorized');
      const writeMs = Math.min(
        MEAL_PHOTO_UPLOAD_MAX_WRITE_MS,
        MEAL_PHOTO_UPLOAD_TX_TIMEOUT_MS - MEAL_PHOTO_UPLOAD_TX_MARGIN_MS - (nowMs - startedMs),
      );
      if (writeMs < MEAL_PHOTO_UPLOAD_MIN_WRITE_MS) throw new ProblemException('storage_unavailable');
      try {
        await storage.upload(MEAL_PHOTO_BUCKET, mealPhotoPath(verified.userId, id), body, contentType, {
          upsert: false,
          timeoutMs: writeMs,
        });
      } catch (error) {
        if (error instanceof StorageError && error.status === 409) throw new ProblemException('already_exists');
        // An aborted write can still finish in Storage after the locks are released. A retry then answers `409`
        // (the photo is there), and a photo nothing needs any more is removed by the next sweep (#590).
        throw new ProblemException('storage_unavailable');
      }
    });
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
    // Decide on the deadline only with the row locked and the current time: an upload or the photo sweep holding it
    // finishes first, and a submit that waited for the lock can't pass a deadline that went by meanwhile.
    const row = await this.find(tx, id, true);
    if (row.status !== 'awaiting_upload') return recognitionView(row);
    const late = sql`created_at <= clock_timestamp() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES})`;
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
    await assertAiSwitchedOn(tx);
    await assertHealthDataConsent(tx);
    if (!(await hasActiveConsent(tx, AI_FEATURES.nutrition_recognition.purpose)))
      throw new ProblemException('ai_consent_required');
  }

  private async assertQuota(tx: Transaction): Promise<void> {
    if (!(await tryLockAiQuota(tx))) throw new ProblemException('rate_limited');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
  }
}
