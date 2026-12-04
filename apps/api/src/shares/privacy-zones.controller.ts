import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  PRIVACY_ZONE_MAX_PER_USER,
  type PrivacyZone,
  PrivacyZoneCreate,
  type PrivacyZoneList,
  PrivacyZoneUpdate,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

interface PrivacyZoneRow {
  readonly id: string;
  readonly label: string;
  readonly center_lat: number;
  readonly center_lng: number;
  readonly radius_m: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const iso = (value: string) => new Date(value).toISOString();

const view = (row: PrivacyZoneRow): PrivacyZone => ({
  id: row.id,
  label: row.label,
  centerLat: row.center_lat,
  centerLng: row.center_lng,
  radiusM: row.radius_m,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

/**
 * User-defined privacy zones (task 1.10a): circular areas (home, work) excluded from shared routes and share
 * previews. Changes apply immediately to every existing share link because redaction runs on read.
 */
@Controller('privacy-zones')
export class PrivacyZonesController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<PrivacyZoneList> {
    const { rows } = await tx.execute<{ row: PrivacyZoneRow }>(
      sql`select to_jsonb(z) as row from app.privacy_zones z
          where z.user_id = app.current_user_id()
          order by z.created_at asc, z.id asc`,
    );
    return { items: rows.map((r) => view(r.row)) };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<PrivacyZone> {
    const parsed = PrivacyZoneCreate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    // Serialize creates per user so concurrent requests cannot race past the zone limit.
    await tx.execute(sql`select from app.profiles where user_id = app.current_user_id() for update`);
    const { rows: countRows } = await tx.execute<{ count: number }>(
      sql`select count(*)::int as count from app.privacy_zones where user_id = app.current_user_id()`,
    );
    if ((countRows[0]?.count ?? 0) >= PRIVACY_ZONE_MAX_PER_USER) throw new ProblemException('privacy_zone_limit');
    const { label, centerLat, centerLng, radiusM } = parsed.data;
    const { rows } = await tx.execute<{ row: PrivacyZoneRow }>(
      sql`insert into app.privacy_zones as z (user_id, label, center_lat, center_lng, radius_m)
          values (app.current_user_id(), ${label}, ${centerLat}, ${centerLng}, ${radiusM})
          returning to_jsonb(z) as row`,
    );
    return view(rows[0]!.row);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<PrivacyZone> {
    const parsed = PrivacyZoneUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const changes: SQL[] = [];
    if (parsed.data.label !== undefined) changes.push(sql`label = ${parsed.data.label}`);
    if (parsed.data.centerLat !== undefined) changes.push(sql`center_lat = ${parsed.data.centerLat}`);
    if (parsed.data.centerLng !== undefined) changes.push(sql`center_lng = ${parsed.data.centerLng}`);
    if (parsed.data.radiusM !== undefined) changes.push(sql`radius_m = ${parsed.data.radiusM}`);
    const { rows } = await tx.execute<{ row: PrivacyZoneRow }>(
      sql`update app.privacy_zones z set ${sql.join(changes, sql`, `)}
          where z.id = ${id} and z.user_id = app.current_user_id()
          returning to_jsonb(z) as row`,
    );
    const updated = rows[0]?.row;
    if (updated === undefined) throw new ProblemException('not_found');
    return view(updated);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const { rowCount } = await tx.execute(
      sql`delete from app.privacy_zones where id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }
}
