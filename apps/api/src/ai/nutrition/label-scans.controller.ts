import { randomUUID } from 'node:crypto';

import { Controller, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { AI_RECOGNITION_MAX_PHOTO_BYTES, type NutritionLabel, type NutritionLabelScanUpload } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { lockAccountStatus } from '../../account-deletion/purge.js';
import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { STORAGE } from '../../data-export/data-export.controller.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, withRequestUser } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import type { Storage } from '../../storage/storage.js';
import { aiEgressAllowed, assertAiSwitchedOn } from '../egress.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { nutritionLabelPrompt } from '../prompts/nutrition-label.js';
import { type AiEgress, AiOutputInvalid, runPrompt } from '../run.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { lockAiQuota, withinQuota } from '../usage.js';
import { stripImageMetadata } from './image-metadata.js';
import { labelPhotoPath, labelResult } from './label.js';
import { labelScanLock, MEAL_PHOTO_BUCKET, MEAL_PHOTO_TYPES, sniffImage } from './recognition.js';

/** Scans per client IP and minute, on top of the per-user daily AI quota. */
const SCANS_PER_MINUTE = 10;
/** Scans in flight per API instance: each holds a pooled connection for the model call (see routine generation). */
const MAX_CONCURRENT_SCANS = 3;
/**
 * Longest a label read holds its photo's lock (quota wait, download and the call with its retry): the sweep skips a
 * locked photo, so this bound keeps its removal within the privacy policy's 4 hours (#590).
 */
const LABEL_READ_TX_TIMEOUT_MS = 5 * 60_000;

type Claims = NonNullable<IdentifiedRequest['claims']>;

/**
 * Nutrition label scans (#472): a photo of a nutrition facts table pre-fills the custom-food form. The photo takes the
 * 3.8a path (a signed upload into `meal-photos/<user_id>/labels/<id>`, metadata stripped, sent once through the egress gate
 * on the vision model, counted against the quota), but the read is synchronous like routine generation: the user
 * waits on the form. The photo is deleted right after the read, whatever its outcome; the meal photo sweep removes
 * one that was never read. Nothing is stored: the client saves the custom food through the custom-food API.
 */
@Controller('ai/nutrition/label-scans')
export class NutritionLabelScansController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(STORAGE) private readonly storage: Storage | undefined,
  ) {}

  /** The users with a read in flight on this instance. */
  private readonly running = new Set<string>();

  @Post()
  @HttpCode(201)
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async create(@Req() request: IdentifiedRequest): Promise<NutritionLabelScanUpload> {
    const claims = this.claims(request);
    const storage = this.services().storage;
    await withRequestUser(this.db, claims, (tx) => this.assertCallable(tx));
    const id = randomUUID();
    const url = await storage.signUpload(MEAL_PHOTO_BUCKET, labelPhotoPath(claims.sub, id)).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    return { id, upload: { url, maxBytes: AI_RECOGNITION_MAX_PHOTO_BYTES, contentTypes: [...MEAL_PHOTO_TYPES] } };
  }

  @Post(':id/read')
  @HttpCode(200)
  @OwnTransactions()
  @Throttle({ default: { limit: SCANS_PER_MINUTE, ttl: seconds(60) } })
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: IdentifiedRequest, @Param('id', new ParseUUIDPipe()) id: string): Promise<NutritionLabel> {
    const claims = this.claims(request);
    const services = this.services();
    if (this.running.has(claims.sub) || this.running.size >= MAX_CONCURRENT_SCANS)
      throw new ProblemException('rate_limited');
    this.running.add(claims.sub);
    const path = labelPhotoPath(claims.sub, id);
    try {
      const result = await withRequestUser(this.db, claims, async (tx) => {
        // A bounded claim: the sweep skips a photo while this lock is held, and still meets the retention deadline.
        await tx.execute(sql`select set_config('transaction_timeout', ${`${LABEL_READ_TX_TIMEOUT_MS}ms`}, true)`);
        const { rows } = await tx.execute<{ locked: boolean }>(
          sql`select pg_try_advisory_xact_lock(${labelScanLock(claims.sub, id)}) as locked`,
        );
        if (!rows[0]!.locked) throw new ProblemException('rate_limited');
        // The sweep may have removed a photo past retention just before; the read then answers `not_found`.

        try {
          // A provider failure still commits the usage recorded by runPrompt.
          return { ok: true as const, label: await this.run(tx, claims, path, services) };
        } catch (error) {
          return { ok: false as const, error };
        } finally {
          // Only the lock holder cleans up. Keep the claim until the removal settles.
          await services.storage.remove(MEAL_PHOTO_BUCKET, [path]).catch(() => undefined);
        }
      });
      if (!result.ok) throw result.error;
      return result.label;
    } finally {
      this.running.delete(claims.sub);
    }
  }

  private async run(
    tx: Transaction,
    claims: Claims,
    path: string,
    { models, storage }: { models: ModelRegistry; storage: Storage },
  ): Promise<NutritionLabel> {
    // Match the egress lock order: quota, account, then consents.
    await lockAiQuota(tx);
    await lockAccountStatus(tx, 'shared');
    await this.assertCallable(tx);
    const { rows } = await tx.execute<{ locale: 'de' | 'en' }>(
      sql`select locale from app.profiles where user_id = app.current_user_id()`,
    );
    const locale = rows[0]?.locale ?? 'en';
    const bytes = await storage.download(MEAL_PHOTO_BUCKET, path).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    if (bytes === undefined) throw new ProblemException('not_found');
    const mediaType = sniffImage(bytes);
    const stripped = mediaType === undefined ? undefined : stripImageMetadata(bytes, mediaType);
    if (mediaType === undefined || stripped === undefined) throw new ProblemException('unsupported_media_type');

    const egress: AiEgress = async (_userId, feature, fn) =>
      (await aiEgressAllowed(tx, feature)) ? fn(tx) : undefined;
    let outcome;
    try {
      outcome = await runPrompt({ db: this.db, models, egress }, nutritionLabelPrompt, {
        userId: claims.sub,
        input: { photo: { data: stripped, mediaType } },
        locale,
      });
    } catch (error) {
      if (error instanceof AiOutputInvalid) throw new ProblemException('ai_output_invalid');
      throw error;
    }
    if (outcome.status === 'unavailable') throw new ProblemException('ai_unavailable');
    if (outcome.status === 'refused') throw new ProblemException('ai_consent_required');
    return { ...labelResult(outcome.output), prompt: outcome.prompt, model: outcome.modelId };
  }

  private claims(request: IdentifiedRequest): Claims {
    if (request.claims === undefined) throw new ProblemException('unauthorized');
    return request.claims;
  }

  /** AI and Storage configured. */
  private services(): { models: ModelRegistry; storage: Storage } {
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    if (this.storage === undefined) throw new ProblemException('storage_unavailable');
    return { models: this.models, storage: this.storage };
  }

  /** Both consents the egress needs, and room in today's quota. */
  private async assertCallable(tx: Transaction): Promise<void> {
    await assertAiSwitchedOn(tx);
    await assertHealthDataConsent(tx);
    if (!(await hasActiveConsent(tx, AI_FEATURES.nutrition_recognition.purpose)))
      throw new ProblemException('ai_consent_required');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
  }
}
