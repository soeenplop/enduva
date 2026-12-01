import { Body, Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import {
  ACTIVITY_IMPORT_MAX_BYTES,
  ACTIVITY_IMPORT_MAX_OPEN,
  type ActivityImport,
  ActivityImportCreate,
  type ActivityImportList,
  type ActivityImportUpload,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { afterCommit, type IdentifiedRequest, RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import type { Storage } from '../storage/storage.js';

// File import (task 1.4a, ADR-0003 → File import): the client creates an import and gets a signed upload URL for its
// file, uploads, then submits it; the worker parses the file (src/activity-import/job.ts) and the client polls the
// status. Creating and submitting process health data and need the consent; reading doesn't.

export const IMPORT_BUCKET = 'activity-files';
/** The original file of an import. UUIDs in canonical lower case, so the export and deletion find them. */
export const importObjectPath = (userId: string, importId: string) =>
  `${userId.toLowerCase()}/${importId.toLowerCase()}`;

/** How long Supabase's signed upload URLs stay valid; an import still awaiting its file after this never gets one. */
export const SIGNED_UPLOAD_LIFETIME_HOURS = 2;
/**
 * An import may be submitted until this many minutes after it was created: the upload URL's lifetime plus a margin for
 * an upload that finished just before the URL expired. Later, submit fails it with `upload_missing`.
 */
export const SUBMIT_DEADLINE_MINUTES = SIGNED_UPLOAD_LIFETIME_HOURS * 60 + 15;
/**
 * The worker's cleanup fails imports still awaiting their file only after this many minutes, well after the submit
 * deadline, so it never fails (and sweeps the file of) an import a client can still submit.
 */
export const UPLOAD_ABANDONED_MINUTES = SUBMIT_DEADLINE_MINUTES + 15;

/**
 * Cancels the user's unfinished imports (task 0.13a: nothing processes health data after a withdrawal): they fail with
 * `consent_required`. Returns their file keys, for the caller to remove after the commit. Called right after the
 * withdrawal's consent update, which waits for an import the worker is running (it holds the consent row locked), so
 * that one has ended; a `parsing` import the worker claimed but hasn't started is cancelled here, and its job finds it
 * failed and stops.
 */
export async function cancelPendingImports(tx: Transaction): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string; user_id: string }>(
    sql`update app.activity_imports set status = 'failed', error = 'consent_required'
        where user_id = app.current_user_id() and status in ('awaiting_upload', 'queued', 'parsing')
        returning id, user_id`,
  );
  return rows.map((row) => importObjectPath(row.user_id, row.id));
}

/** An `app.activity_imports` row as `to_jsonb` renders it. */
interface Row {
  readonly id: string;
  readonly user_id: string;
  readonly status: ActivityImport['status'];
  readonly format: ActivityImport['format'];
  readonly error: ActivityImport['error'];
  readonly activity_id: string | null;
  readonly duplicate: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Whether the runtime knows the IANA time zone (aliases included). */
function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const iso = (value: string) => new Date(value).toISOString();

const view = (row: Row): ActivityImport => ({
  id: row.id,
  status: row.status,
  format: row.format,
  error: row.error,
  activityId: row.activity_id,
  duplicate: row.duplicate,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

async function one(tx: Transaction, query: ReturnType<typeof sql>): Promise<Row | undefined> {
  const { rows } = await tx.execute<{ row: Row }>(query);
  return rows[0]?.row;
}

@Controller('activity-imports')
export class ActivityImportsController {
  constructor(@Inject(STORAGE) private readonly storage: Storage | undefined) {}

  /** The latest 50 imports, newest first. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<ActivityImportList> {
    const { rows } = await tx.execute<{ row: Row }>(
      sql`select to_jsonb(i) as row from app.activity_imports i where i.user_id = app.current_user_id()
          order by i.created_at desc, i.id desc limit 50`,
    );
    return { items: rows.map((r) => view(r.row)) };
  }

  /**
   * Creates an import and a signed URL to upload its file to. Needs the health-data consent. At most
   * `ACTIVITY_IMPORT_MAX_OPEN` unfinished imports per user (`429 rate_limited`); one still awaiting its file after the
   * upload URL expired holds no slot.
   */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<ActivityImportUpload> {
    const parsed = ActivityImportCreate.safeParse(body);
    if (!parsed.success || !isTimeZone(parsed.data.timeZone)) throw new ProblemException('bad_request');
    const { storage } = this;
    if (storage === undefined) throw new ProblemException('storage_unavailable');
    await assertHealthDataConsent(tx);
    // Serialises a user's creates, so the open-import count can't be raced past.
    await tx.execute(sql`select from app.profiles where user_id = app.current_user_id() for update`);
    const { rows } = await tx.execute<{ open: number }>(
      sql`select count(*)::int as open from app.activity_imports
          where user_id = app.current_user_id() and (status in ('queued', 'parsing')
            or status = 'awaiting_upload'
              and created_at > now() - make_interval(mins => ${SUBMIT_DEADLINE_MINUTES}))`,
    );
    if (rows[0]!.open >= ACTIVITY_IMPORT_MAX_OPEN) throw new ProblemException('rate_limited');
    const row = (await one(
      tx,
      sql`insert into app.activity_imports as i (user_id, time_zone)
          values (app.current_user_id(), ${parsed.data.timeZone}) returning to_jsonb(i) as row`,
    ))!;
    const url = await storage.signUpload(IMPORT_BUCKET, importObjectPath(row.user_id, row.id)).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    return { import: view(row), upload: { url, maxBytes: ACTIVITY_IMPORT_MAX_BYTES } };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ActivityImport> {
    const row = await one(tx, sql`select to_jsonb(i) as row from app.activity_imports i where i.id = ${id}`);
    if (row === undefined) throw new ProblemException('not_found');
    return view(row);
  }

  /**
   * Queues the uploaded file for parsing: app.submit_activity_import() turns the row `queued` and inserts its job in
   * one statement. Idempotent: an import past `awaiting_upload` is returned as it is. After the submit deadline (the
   * upload URL's lifetime plus 15 minutes) it fails with `upload_missing`. Needs the health-data consent.
   */
  @Post(':id/submit')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async submit(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ActivityImport> {
    await assertHealthDataConsent(tx);
    // Past the submit deadline the import fails instead, so the worker's cleanup (later still) and a submit never race.
    await tx.execute(
      sql`update app.activity_imports set status = 'failed', error = 'upload_missing'
          where id = ${id} and status = 'awaiting_upload'
            and created_at <= now() - make_interval(mins => ${SUBMIT_DEADLINE_MINUTES})`,
    );
    await tx.execute(sql`select app.submit_activity_import(${id})`);
    return this.get(tx, id);
  }

  /**
   * Cancels an unsubmitted import (`awaiting_upload` → `failed` with `cancelled`), immediately releasing its
   * open-import slot and removing any uploaded object after commit. Idempotent: an import already past
   * `awaiting_upload` is returned as it is. Works without the health-data consent.
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancel(
    @RequestTx() tx: Transaction,
    @Req() request: IdentifiedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ActivityImport> {
    const cancelled = await one(
      tx,
      sql`update app.activity_imports as i set status = 'failed', error = 'cancelled'
          where i.id = ${id} and i.status = 'awaiting_upload'
          returning to_jsonb(i) as row`,
    );
    if (cancelled !== undefined) {
      const { storage } = this;
      if (storage !== undefined) {
        const path = importObjectPath(cancelled.user_id, cancelled.id);
        afterCommit(request, () => storage.remove(IMPORT_BUCKET, [path]));
      }
      return view(cancelled);
    }
    return this.get(tx, id);
  }
}
