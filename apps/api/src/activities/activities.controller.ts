import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Res,
} from '@nestjs/common';
import {
  type Activity,
  ACTIVITY_LIST_DEFAULT_LIMIT,
  type ActivityList,
  ActivityListQuery,
  type ActivitySport,
  type ActivitySummary,
  ActivityUpdate,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { HUNDRED_METRES_M, KILOMETRE_M, speedMps, speedToPace } from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';
import type { Response } from 'express';
import * as z from 'zod';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ifMatchVersion, resourceEtag } from '../me/etag.js';
import { ProblemException } from '../problem/problem.js';
import { ACTIVITY_COLUMNS } from './activity-entity.js';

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

const detail = (row: Row): Activity => ({ ...summary(row), laps: row['laps'] as Activity['laps'] });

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
    response.setHeader('ETag', resourceEtag(ETAG_KIND, row.id, row.version));
    return detail(row);
  }

  /**
   * Edits the user-editable metadata. Needs `If-Match` with the ETag from `GET` (missing `428`, outdated `412`) and
   * the health-data consent (`403 consent_required`).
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
    const version = ifMatchVersion(ifMatch, id, ETAG_KIND);
    await assertHealthDataConsent(tx);
    await tx.execute(sql`select app.sync_begin()`);
    const current = await liveRow(tx, id, true);
    if (current === undefined) throw new ProblemException('not_found');
    if (version !== current.version) throw new ProblemException('precondition_failed');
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
    response.setHeader('ETag', resourceEtag(ETAG_KIND, row.id, row.version));
    return detail(row);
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
