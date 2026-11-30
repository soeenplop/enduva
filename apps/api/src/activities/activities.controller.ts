import { randomUUID } from 'node:crypto';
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
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  type Activity,
  ACTIVITY_LIST_DEFAULT_LIMIT,
  type ActivityList,
  ActivityListQuery,
  type ActivitySport,
  type ActivityStreams,
  type ActivitySummary,
  ActivityUpdate,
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
import { ACTIVITY_COLUMNS } from './activity-entity.js';
import {
  parseStream,
  readBody,
  serializeStream,
  STREAM_BUCKET,
  STREAM_UPLOAD_TIMEOUT_MS,
  streamObjectPath,
  summarizeStream,
} from './streams.js';

// REST view of the synced activities (task 1.1). Reads and deletes work without consent; edits need the health-data
// consent like a sync upsert. Writers outside the push lock the user's feed first (`app.sync_begin()`, ADR-0004), and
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

/** Average pace per sport, from the stored average speed or else distance over moving (or elapsed) time. */
function pace(row: Row): ActivitySummary['pace'] {
  const sport = row['sport'] as ActivitySport;
  if (sport === 'ride') return null;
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

const streamsOf = (row: StreamRow): ActivityStreams => ({
  sampleCount: row.sample_count,
  durationS: row.duration_s,
  channels: row.channels,
  preview: row.preview,
  routePolyline: row.route_polyline,
  splits: row.splits,
  updatedAt: row.updated_at,
});

const detail = (row: Row, streams?: StreamRow | null): Activity => ({
  ...summary(row),
  laps: row['laps'] as Activity['laps'],
  ...(streams ? { streams: streamsOf(streams) } : {}),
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

async function liveRow(tx: Transaction, id: string, lock = false): Promise<Row | undefined> {
  const { rows } = await tx.execute<{ row: Row }>(
    sql`select to_jsonb(a) as row from app.activities a where a.id = ${id} and a.deleted_at is null
        ${lock ? sql`for update` : sql``}`,
  );
  return rows[0]?.row;
}

@Controller('activities')
export class ActivitiesController {
  constructor(
    @Inject(STORAGE) private readonly storage: Storage | undefined,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  /** Live activities, newest first, with optional sport and start-time filters; cursor-paginated. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<ActivityList> {
    const parsed = ActivityListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { sport, from, to, cursor, limit = ACTIVITY_LIST_DEFAULT_LIMIT } = parsed.data;
    const after = cursor === undefined ? undefined : decodeCursor(cursor);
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

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Activity> {
    const row = await liveRow(tx, id);
    if (row === undefined) throw new ProblemException('not_found');
    const streams = await streamRow(tx, row.id);
    response.setHeader('ETag', detailEtag(row, streams));
    return detail(row, streams);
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

    const { streams, replaced } = await withRequestUser(this.db, claims, async (tx) => {
      await assertHealthDataConsent(tx);
      // Locked, so a delete waits until the stream row is written. The id is the stored one: canonical lower case,
      // whatever spelling the route had, so every key of the activity lives under one folder.
      const { rows } = await tx.execute<{ id: string; user_id: string; sport: Activity['sport'] }>(
        sql`select id, user_id, sport from app.activities where id = ${id} and deleted_at is null for share`,
      );
      const activity = rows[0];
      if (activity === undefined) throw new ProblemException('not_found');
      const derived = summarizeStream(stream, activity.sport);
      // One upload per activity at a time, the first one included: the row and the object it names always come from
      // the same upload. Taken after the ownership check, so nobody waits on another user's activity.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`activity_streams:${activity.id}`}, 0))`);
      const previous = await streamRow(tx, activity.id);
      const revision = randomUUID();
      await storage
        .upload(
          STREAM_BUCKET,
          streamObjectPath(activity.user_id, activity.id, revision),
          serializeStream(stream),
          'application/gzip',
        )
        .catch(() => {
          throw new ProblemException('storage_unavailable');
        });
      const { rows: written } = await tx.execute<{ row: StreamRow }>(
        sql`insert into app.activity_streams as s
              (activity_id, user_id, sample_count, duration_s, channels, preview, route_polyline, splits, revision)
            values (${activity.id}, app.current_user_id(), ${derived.sampleCount}, ${derived.durationS},
                    ${`{${derived.channels.join(',')}}`}, ${JSON.stringify(derived.preview)}, ${derived.routePolyline},
                    ${JSON.stringify(derived.splits)}, ${revision})
            on conflict (activity_id) do update set sample_count = excluded.sample_count,
              duration_s = excluded.duration_s, channels = excluded.channels, preview = excluded.preview,
              route_polyline = excluded.route_polyline, splits = excluded.splits, revision = excluded.revision
            returning to_jsonb(s) as row`,
      );
      return {
        streams: streamsOf(written[0]!.row),
        replaced:
          previous === undefined ? undefined : streamObjectPath(activity.user_id, activity.id, previous.revision),
      };
    });
    // After the commit, best effort: a leftover old object is never served and goes with the activity's purge.
    if (replaced !== undefined) await storage.remove(STREAM_BUCKET, [replaced]).catch(() => undefined);
    return streams;
  }

  /**
   * The full stream, streamed from Storage as gzip JSON (`Content-Encoding: gzip`), authorised on this request and
   * never as a signed URL (02-architecture → Authorisation).
   */
  @Get(':id/streams')
  @Header('Cache-Control', 'no-store')
  async getStreams(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    // The key from the stored ids and the row's revision: the object of exactly the derived data the detail shows.
    const { rows } = await tx.execute<{ id: string; user_id: string; revision: string }>(
      sql`select a.id, a.user_id, s.revision from app.activities a join app.activity_streams s on s.activity_id = a.id
          where a.id = ${id} and a.deleted_at is null`,
    );
    const found = rows[0];
    if (found === undefined) throw new ProblemException('not_found');
    if (this.storage === undefined) throw new ProblemException('storage_unavailable');
    const path = streamObjectPath(found.user_id, found.id, found.revision);
    const body = await this.storage.open(STREAM_BUCKET, path).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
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
    const current = await liveRow(tx, id, true);
    if (current === undefined) throw new ProblemException('not_found');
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
    response.setHeader('ETag', detailEtag(row, streams));
    return detail(row, streams);
  }

  /** Deletes the activity: a tombstone that devices pull (ADR-0004). Works without consent. `204`. */
  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async delete(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await tx.execute(sql`select app.sync_begin()`);
    const { rowCount } = await tx.execute(
      sql`update app.activities set deleted_at = now() where id = ${id} and deleted_at is null`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }
}
