import { Readable } from 'node:stream';

import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  type Activity,
  MergeActivities,
  DuplicateQuery,
  ACTIVITY_LIST_DEFAULT_LIMIT,
  type ActivityList,
  type ActivityIndex,
  ActivityIndexQuery,
  ActivityListQuery,
  type ActivitySport,
  type ActivityStreams,
  type ActivitySummary,
  type ActivityTrainingLoad,
  ActivityUpdate,
  type HeartRateZoneDistribution,
  type PersonalRecordList,
  PersonalRecordsQuery,
  STREAM_MAX_UPLOAD_BYTES,
} from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { HUNDRED_METRES_M, KILOMETRE_M, speedMps, speedToPace } from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';
import type { Response } from 'express';
import * as z from 'zod';

import { assertHealthDataConsent } from '../consent/consent.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { resourceEtag } from '../me/etag.js';
import { ProblemException } from '../problem/problem.js';
import type { Storage } from '../storage/storage.js';
import { refreshCompletion } from '../plans/completion.js';
import { refreshActivityLoad } from '../training-load/activity-load.js';
import { listDuplicates, prepareMerge } from './duplicates.js';
import { ACTIVITY_COLUMNS } from './activity-entity.js';
import { type ActivityLoadDetailInput, listPersonalRecords, loadActivityDetailDerivations } from './records.js';
import {
  openCurrentStream,
  parseStream,
  readBody,
  STREAM_UPLOAD_TIMEOUT_MS,
  STREAM_UPLOAD_TX_TIMEOUT_MS,
  writeStream,
} from './streams.js';

// REST view of the synced activities (task 1.1). Reads and edits need the health-data consent (`403
// consent_required`), like a sync pull or upsert; deletes work without it, as export and deletion stay available
// after a withdrawal (02-architecture → health-data consent). Writers outside the push lock the user's feed first (`app.sync_begin()`, ADR-0004), and
// the stamp trigger bumps the version, so a device's queued edit against the old one becomes a conflict.

/** An `app.activities` row as `to_jsonb` renders it. */
type Row = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly version: number;
  readonly started_at: string;
  readonly created_at: string;
  readonly updated_at: string;
};

const ETAG_KIND = 'activity';

/**
 * Average pace per sport, from the stored average speed or else distance over moving (or elapsed) time. None for a
 * ride (speed instead) or another sport (padel, HIIT …: a pace means nothing there).
 */
function pace(row: Row): ActivitySummary['pace'] {
  const sport = row['sport'] as ActivitySport;
  if (sport === 'ride' || sport === 'other') return null;
  const unitM = sport === 'swim_pool' || sport === 'swim_open_water' ? HUNDRED_METRES_M : KILOMETRE_M;
  const distance = row['distance_m'] as number | null;
  const time = (row['moving_time_s'] ?? row['duration_s']) as number;
  const speed = (row['avg_speed_mps'] as number | null) ?? (distance === null ? null : speedMps(distance, time));
  const seconds = speed === null ? null : speedToPace(speed, unitM);
  return seconds === null ? null : { unitM, seconds };
}

function summary(row: Row): ActivitySummary {
  const fields = Object.fromEntries(
    Object.entries(ACTIVITY_COLUMNS)
      .filter(([field]) => field !== 'laps')
      .map(([field, column]) => [field, row[column] ?? null]),
  );
  return {
    id: row.id,
    version: row.version,
    ...(fields as Omit<ActivitySummary, 'id' | 'version' | 'pace' | 'createdAt' | 'updatedAt'>),
    pace: pace(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** An `app.activity_streams` row as `to_jsonb` renders it. */
type StreamRow = {
  readonly sample_count: number;
  readonly duration_s: number;
  readonly channels: ActivityStreams['channels'];
  readonly preview: ActivityStreams['preview'];
  readonly route_polyline: string | null;
  readonly splits: ActivityStreams['splits'];
  readonly revision: string;
  readonly updated_at: string;
};

/** Splits are 1 km splits, which mean nothing for another sport: an activity changed to `other` drops its stored ones. */
const streamsOf = (row: StreamRow, sport?: ActivitySport): ActivityStreams => ({
  sampleCount: row.sample_count,
  durationS: row.duration_s,
  channels: row.channels,
  preview: row.preview,
  routePolyline: row.route_polyline,
  splits: sport === 'other' ? [] : row.splits,
  updatedAt: row.updated_at,
});

const detail = (
  row: Row,
  streams?: StreamRow | null,
  heartRateZones?: HeartRateZoneDistribution,
  trainingLoad?: ActivityTrainingLoad,
): Activity => ({
  ...summary(row),
  laps: row['laps'] as Activity['laps'],
  ...(streams ? { streams: streamsOf(streams, row['sport'] as ActivitySport) } : {}),
  ...(heartRateZones ? { heartRateZones } : {}),
  ...(trainingLoad ? { trainingLoad } : {}),
});

const loadDetailInput = (row: Row, localDate: string): ActivityLoadDetailInput => ({
  id: row.id,
  version: row.version,
  sport: row['sport'] as ActivitySport,
  localDate,
  durationS: row['duration_s'] as number,
  movingTimeS: (row['moving_time_s'] as number | null) ?? null,
  distanceM: (row['distance_m'] as number | null) ?? null,
  avgHeartRate: (row['avg_heart_rate'] as number | null) ?? null,
  maxHeartRate: (row['max_heart_rate'] as number | null) ?? null,
  rpe: (row['rpe'] as number | null) ?? null,
});

async function streamRow(tx: Transaction, id: string): Promise<StreamRow | undefined> {
  const { rows } = await tx.execute<{ row: StreamRow }>(
    sql`select to_jsonb(s) as row from app.activity_streams s where s.activity_id = ${id}`,
  );
  return rows[0]?.row;
}

/**
 * The strong ETag of the detail: it shows the activity and its stream's derived data, so the tag covers the
 * activity's version and the stream revision (ADR-0003 → REST representation).
 */
const detailEtag = (row: Row, streams: StreamRow | undefined) =>
  resourceEtag(ETAG_KIND, row.id, row.version, streams?.revision ?? 'none');

const CursorWire = z.strictObject({ s: z.iso.datetime({ offset: true }), i: z.uuid() });

function decodeCursor(token: string): z.output<typeof CursorWire> {
  try {
    return CursorWire.parse(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
  } catch {
    throw new ProblemException('bad_request');
  }
}

const encodeCursor = (row: Row) => Buffer.from(JSON.stringify({ s: row.started_at, i: row.id })).toString('base64url');

async function liveRow(
  tx: Transaction,
  id: string,
  lock = false,
): Promise<{ readonly row: Row; readonly localDate: string } | undefined> {
  const { rows } = await tx.execute<{ row: Row; local_date: string }>(
    sql`select to_jsonb(a) as row, app.local_date(a.started_at, a.time_zone)::text as local_date
        from app.activities a where a.id = ${id} and a.deleted_at is null
        ${lock ? sql`for update` : sql``}`,
  );
  const found = rows[0];
  return found === undefined ? undefined : { row: found.row, localDate: found.local_date };
}

@Controller('activities')
export class ActivitiesController {
  constructor(
    @Inject(STORAGE) private readonly storage: Storage | undefined,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  /** Live activities, newest first, with optional sport and start-time filters; cursor-paginated. Needs consent. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<ActivityList> {
    const parsed = ActivityListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { sport, from, to, cursor, limit = ACTIVITY_LIST_DEFAULT_LIMIT } = parsed.data;
    const after = cursor === undefined ? undefined : decodeCursor(cursor);
    await assertHealthDataConsent(tx);
    const conditions: SQL[] = [sql`a.deleted_at is null`];
    if (sport !== undefined) conditions.push(sql`a.sport = ${sport}`);
    if (from !== undefined) conditions.push(sql`a.started_at >= ${from}::timestamptz`);
    if (to !== undefined) conditions.push(sql`a.started_at < ${to}::timestamptz`);
    if (after !== undefined) conditions.push(sql`(a.started_at, a.id) < (${after.s}::timestamptz, ${after.i}::uuid)`);
    const { rows } = await tx.execute<{ row: Row }>(
      sql`select to_jsonb(a) - 'laps' as row from app.activities a
          where a.user_id = app.current_user_id() and ${sql.join(conditions, sql` and `)}
          order by a.started_at desc, a.id desc limit ${limit + 1}`,
    );
    const page = rows.slice(0, limit).map((r) => r.row);
    const last = page.at(-1);
    return { items: page.map(summary), nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
  }

  /**
   * Ids, start times and whether a share link exists, newest first: what deleting an activity or revoking its link
   * needs, both of which work without the consent (02-architecture: deletion stays available). Before `:id`.
   */
  @Get('index')
  @Header('Cache-Control', 'no-store')
  async index(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<ActivityIndex> {
    const parsed = ActivityIndexQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { offset = 0, limit = ACTIVITY_LIST_DEFAULT_LIMIT } = parsed.data;
    const { rows } = await tx.execute<{ id: string; started_at: string; shared: boolean }>(
      sql`select a.id, a.started_at,
                 exists (select from app.activity_shares s where s.activity_id = a.id) as shared
          from app.activities a where a.user_id = app.current_user_id() and a.deleted_at is null
          order by a.started_at desc, a.id desc offset ${offset} limit ${limit + 1}`,
    );
    return {
      items: rows.slice(0, limit).map((row) => ({
        id: row.id,
        startedAt: new Date(row.started_at).toISOString(),
        shared: row.shared,
      })),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  @Get('duplicates')
  @Header('Cache-Control', 'no-store')
  async duplicates(@RequestTx() tx: Transaction, @Query() query: unknown) {
    const parsed = DuplicateQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    return listDuplicates(tx, parsed.data.cursor);
  }

  @Post('duplicates')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async merge(@RequestTx() tx: Transaction, @Body() body: unknown) {
    const parsed = MergeActivities.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await tx.execute(sql`select app.sync_begin()`);
    await assertHealthDataConsent(tx);
    await prepareMerge(tx, parsed.data);
    await this.tombstone(tx, parsed.data.removeId);
  }

  /**
   * Personal records across the user's live activities (best efforts from streams + summary records). Needs consent.
   */
  @Get('records')
  @Header('Cache-Control', 'no-store')
  async records(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<PersonalRecordList> {
    const parsed = PersonalRecordsQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    return listPersonalRecords(tx, this.storage, parsed.data.sport);
  }

  /** The detail with laps, stream summaries and heart-rate zones. Needs consent. */
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Activity> {
    await assertHealthDataConsent(tx);
    const found = await liveRow(tx, id);
    if (found === undefined) throw new ProblemException('not_found');
    const { row, localDate } = found;
    const streams = await streamRow(tx, row.id);
    const { heartRateZones, trainingLoad } = await loadActivityDetailDerivations(
      tx,
      this.storage,
      loadDetailInput(row, localDate),
      streams,
    );
    response.setHeader('ETag', detailEtag(row, streams));
    return detail(row, streams, heartRateZones, trainingLoad);
  }

  /**
   * Uploads the full stream as gzip JSON (`Content-Type: application/gzip`, ADR-0003): validated, stored as a new
   * revision's object and summarised into the preview, route and splits, replacing an earlier stream. Needs a live
   * activity and the health-data consent; doesn't change the activity's version. The body is read before any
   * database work, so a slow client holds no pooled connection (ADR-0003 → Revisions).
   */
  @Put(':id/streams')
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async putStreams(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: IdentifiedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ActivityStreams> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/gzip')
      throw new ProblemException('unsupported_media_type');
    // A refused body is drained, and the connection closed after the problem response.
    const body = await readBody(request, STREAM_MAX_UPLOAD_BYTES, STREAM_UPLOAD_TIMEOUT_MS, () =>
      response.setHeader('Connection', 'close'),
    );
    const stream = parseStream(body);
    const { storage } = this;
    if (storage === undefined) throw new ProblemException('storage_unavailable');

    return withRequestUser(this.db, claims, async (tx) => {
      // Bounded, so the stream sweep's grace period always outlasts an upload that hasn't committed yet.
      await tx.execute(sql`select set_config('transaction_timeout', ${`${STREAM_UPLOAD_TX_TIMEOUT_MS}ms`}, true)`);
      // The user's feed first, before the consent, the activity and the recompute queue, as sync push and the training
      // load worker take it (ADR-0006): a push editing this activity and another one can't deadlock with the upload.
      await tx.execute(sql`select app.sync_begin()`);
      await assertHealthDataConsent(tx);
      // Locked, so a delete waits until the stream row is written. The id is the stored one: canonical lower case,
      // whatever spelling the route had, so every key of the activity lives under one folder.
      const { rows } = await tx.execute<{ id: string; user_id: string; sport: Activity['sport'] }>(
        sql`select id, user_id, sport from app.activities where id = ${id} and deleted_at is null for share`,
      );
      const activity = rows[0];
      if (activity === undefined) throw new ProblemException('not_found');
      return streamsOf((await writeStream(tx, storage, activity, stream)) as StreamRow);
    });
  }

  /**
   * The full stream, streamed from Storage as gzip JSON (`Content-Encoding: gzip`), authorised on this request and
   * never as a signed URL (02-architecture → Authorisation). Needs consent.
   */
  @Get(':id/streams')
  @Header('Cache-Control', 'no-store')
  async getStreams(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    await assertHealthDataConsent(tx);
    if (this.storage === undefined) throw new ProblemException('storage_unavailable');
    const body = await openCurrentStream(tx, this.storage, id);
    if (body === undefined) throw new ProblemException('not_found');
    response.setHeader('Content-Encoding', 'gzip');
    return new StreamableFile(Readable.fromWeb(body), { type: 'application/json' });
  }

  /**
   * Edits the user-editable metadata. Needs `If-Match` with the current ETag of the detail (missing `428`, any other
   * tag `412`, also after a stream replacement) and the health-data consent (`403 consent_required`). Returns the
   * detail with its new tag.
   */
  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Activity> {
    if (ifMatch === undefined) throw new ProblemException('precondition_required');
    const parsed = ActivityUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    await tx.execute(sql`select app.sync_begin()`);
    const found = await liveRow(tx, id, true);
    if (found === undefined) throw new ProblemException('not_found');
    const { row: current, localDate } = found;
    const streams = await streamRow(tx, current.id);
    if (ifMatch.trim() !== detailEtag(current, streams)) throw new ProblemException('precondition_failed');
    const changes = Object.entries(parsed.data).map(
      ([field, value]) =>
        sql`${sql.identifier(ACTIVITY_COLUMNS[field as keyof typeof ACTIVITY_COLUMNS])} = ${value ?? null}`,
    );
    // An empty edit changes nothing, so it takes no new version either.
    const row =
      changes.length === 0
        ? current
        : (
            await tx.execute<{ row: Row }>(
              sql`update app.activities a set ${sql.join(changes, sql`, `)} where a.id = ${id}
                  returning to_jsonb(a) as row`,
            )
          ).rows[0]!.row;
    if (changes.length > 0) {
      await refreshActivityLoad(tx, row.id);
      await refreshCompletion(tx, { kind: 'activity', id: row.id }, false);
    }
    const effectiveDate =
      (
        await tx.execute<{ local_date: string }>(
          sql`select app.local_date(${row.started_at}::timestamptz, ${row['time_zone'] as string})::text as local_date`,
        )
      ).rows[0]?.local_date ?? localDate;
    const { heartRateZones, trainingLoad } = await loadActivityDetailDerivations(
      tx,
      this.storage,
      loadDetailInput(row, effectiveDate),
      streams,
    );
    response.setHeader('ETag', detailEtag(row, streams));
    return detail(row, streams, heartRateZones, trainingLoad);
  }

  /**
   * Deletes the activity: a tombstone that devices pull (ADR-0004), and its day's load recomputed. Works without
   * consent. `204`.
   */
  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async delete(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await tx.execute(sql`select app.sync_begin()`);
    await this.tombstone(tx, id);
  }

  private async tombstone(tx: Transaction, id: string) {
    const { rowCount } = await tx.execute(
      sql`update app.activities set deleted_at = now() where id = ${id} and deleted_at is null`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
    await tx.execute(sql`delete from app.activity_shares where activity_id = ${id}`);
    await tx.execute(sql`delete from app.activity_analyses where activity_id = ${id}`);
    await refreshActivityLoad(tx, id);
    await refreshCompletion(tx, { kind: 'activity', id }, false);
  }
}
