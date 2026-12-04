import { randomBytes } from 'node:crypto';

import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { type ActivityShare, type ActivitySharePreview, ActivityShareUpdate } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { decodePolyline, type PrivacyZoneArea, redactRoute } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

const SHARE_TOKEN_BYTES = 32;

interface ShareRow {
  readonly activity_id: string;
  readonly token: string;
  readonly include_route: boolean;
  readonly include_heart_rate: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

const iso = (value: string) => new Date(value).toISOString();

const view = (row: ShareRow): ActivityShare => ({
  activityId: row.activity_id,
  token: row.token,
  includeRoute: row.include_route,
  includeHeartRate: row.include_heart_rate,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

/**
 * Owner endpoints for managing explicit per-activity public share links and previewing redacted routes before
 * publishing (task 1.10a).
 */
@Controller('activities')
export class ActivitySharesController {
  @Get(':id/share')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ActivityShare> {
    const { rows } = await tx.execute<{ row: ShareRow }>(
      sql`select to_jsonb(s) as row
          from app.activity_shares s
          join app.activities a on a.id = s.activity_id and a.user_id = s.user_id
          where s.activity_id = ${id} and a.deleted_at is null`,
    );
    const row = rows[0]?.row;
    if (row === undefined) throw new ProblemException('not_found');
    return view(row);
  }

  /**
   * Previews the redacted route before publishing: returns ONLY surviving segments outside the user's privacy zones
   * and bounds derived strictly from them, so preview maps never load tiles for redacted areas.
   */
  @Post(':id/share/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<ActivitySharePreview> {
    const parsed = ActivityShareUpdate.safeParse(body ?? {});
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const { includeRoute, includeHeartRate } = parsed.data;

    const { rows: activityRows } = await tx.execute<{ id: string }>(
      sql`select id from app.activities where id = ${id} and deleted_at is null`,
    );
    if (activityRows[0] === undefined) throw new ProblemException('not_found');

    if (!includeRoute) {
      return {
        includeRoute: false,
        includeHeartRate,
        segmentPolylines: [],
        redactedBounds: null,
        pointCount: 0,
        redactedPointCount: 0,
      };
    }

    const { rows: streamRows } = await tx.execute<{ route_polyline: string | null }>(
      sql`select route_polyline from app.activity_streams where activity_id = ${id}`,
    );
    const polyline = streamRows[0]?.route_polyline ?? null;
    if (polyline === null) {
      return {
        includeRoute: true,
        includeHeartRate,
        segmentPolylines: [],
        redactedBounds: null,
        pointCount: 0,
        redactedPointCount: 0,
      };
    }

    const { rows: zoneRows } = await tx.execute<{ center_lat: number; center_lng: number; radius_m: number }>(
      sql`select center_lat, center_lng, radius_m from app.privacy_zones where user_id = app.current_user_id()`,
    );
    const zones: PrivacyZoneArea[] = zoneRows.map((z) => ({
      centerLat: z.center_lat,
      centerLng: z.center_lng,
      radiusM: z.radius_m,
    }));
    const redacted = redactRoute(decodePolyline(polyline), zones);
    return {
      includeRoute: true,
      includeHeartRate,
      segmentPolylines: [...redacted.segmentPolylines],
      redactedBounds: redacted.bounds,
      pointCount: redacted.pointCount,
      redactedPointCount: redacted.redactedPointCount,
    };
  }

  /**
   * Creates or updates an explicit public share link for a live activity. Route and heart rate default to hidden.
   * Requires an active `health_data` consent (`403 consent_required`).
   */
  @Put(':id/share')
  @Header('Cache-Control', 'no-store')
  async upsert(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<ActivityShare> {
    const parsed = ActivityShareUpdate.safeParse(body ?? {});
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);

    const { rows: activityRows } = await tx.execute<{ id: string }>(
      sql`select id from app.activities where id = ${id} and deleted_at is null for share`,
    );
    const activity = activityRows[0];
    if (activity === undefined) throw new ProblemException('not_found');

    const token = randomBytes(SHARE_TOKEN_BYTES).toString('base64url');
    const { includeRoute, includeHeartRate } = parsed.data;
    const { rows } = await tx.execute<{ row: ShareRow }>(
      sql`insert into app.activity_shares as s (activity_id, user_id, token, include_route, include_heart_rate)
          values (${activity.id}, app.current_user_id(), ${token}, ${includeRoute}, ${includeHeartRate})
          on conflict (activity_id) do update
            set include_route = excluded.include_route,
                include_heart_rate = excluded.include_heart_rate
          returning to_jsonb(s) as row`,
    );
    return view(rows[0]!.row);
  }

  /** Revokes the share link immediately so the public endpoint returns 404. Works without health-data consent. */
  @Delete(':id/share')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const { rowCount } = await tx.execute(
      sql`delete from app.activity_shares where activity_id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }
}
