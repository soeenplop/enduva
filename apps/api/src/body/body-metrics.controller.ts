import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  type BodyMetric,
  BodyMetricData,
  type BodyMetricList,
  BodyMetricListQuery,
  type BodyMetricTrend,
  BodyMetricTrendQuery,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { smoothBodyTrend } from '@enduva/domain';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { create, readLive, remove, replace, resource } from '../strength/synced-resource.js';
import type { SyncRow } from '../sync/entity.js';
import { bodyMetricEntity } from './entity.js';

/** Days before `from` whose values still feed the trend, so it doesn't restart at the range's first day. */
const TREND_WARM_UP_DAYS = 90;
/** PostgreSQL has no year 0, so the warm-up starts no earlier than this. */
const FIRST_DAY = '0001-01-01';

/** A measurement's local day, and bounds that narrow the instant scan (local days are at most 14 h off UTC). */
const localDay = sql`app.local_date(t.measured_at, t.time_zone)`;
const inDays = (from: string, to: string) =>
  sql`t.measured_at >= ${from}::date - 1 and t.measured_at < ${to}::date + 2 and ${localDay} between ${from}::date and ${to}::date`;

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * REST view of body metrics (task 3.3b) for the web; devices write through the sync push (ADR-0004), and writes here
 * have the same semantics. Health data: reads and writes need an active `health_data` consent (`403
 * consent_required`), a delete doesn't.
 */
@Controller('body-metrics')
export class BodyMetricsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<BodyMetricList> {
    const parsed = BodyMetricListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const { kind, from, to } = parsed.data;
    const { rows } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.body_metrics t
          where t.deleted_at is null and ${inDays(from, to)} ${kind === undefined ? sql`` : sql`and t.kind = ${kind}`}
          order by t.measured_at desc, t.id`,
    );
    return { items: rows.map(({ row }) => resource<BodyMetric>(bodyMetricEntity, row)) };
  }

  /** Per local day the mean of its values, smoothed over the range and the warm-up days before it. */
  @Get('trend')
  @Header('Cache-Control', 'no-store')
  async trend(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<BodyMetricTrend> {
    const parsed = BodyMetricTrendQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const { kind, from, to } = parsed.data;
    const lead = new Date(Date.parse(from) - TREND_WARM_UP_DAYS * 86_400_000).toISOString().slice(0, 10);
    // An earlier year renders as `0000-…` or `-0000…`, both sorting before the first day.
    const warmUp = lead < FIRST_DAY ? FIRST_DAY : lead;
    const { rows } = await tx.execute<{ date: string; value: number }>(
      sql`select ${localDay}::text as date, avg(t.value)::float8 as value from app.body_metrics t
          where t.deleted_at is null and t.kind = ${kind} and ${inDays(warmUp, to)}
          group by 1 order by 1`,
    );
    const days = smoothBodyTrend(rows)
      .filter((point) => point.date >= from)
      .map((point) => ({ date: point.date, value: round(point.value), trend: round(point.trend) }));
    return { kind, days };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BodyMetric> {
    await assertHealthDataConsent(tx);
    return resource<BodyMetric>(bodyMetricEntity, await readLive(tx, bodyMetricEntity, id, res));
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(
    @RequestTx() tx: Transaction,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BodyMetric> {
    await assertHealthDataConsent(tx);
    // HealthKit samples come through the sync push, which stores each one once.
    if (BodyMetricData.safeParse(body).data?.source !== 'manual') throw new ProblemException('bad_request');
    return resource<BodyMetric>(bodyMetricEntity, await create(tx, bodyMetricEntity, body, res));
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store')
  async replace(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BodyMetric> {
    await assertHealthDataConsent(tx);
    return resource<BodyMetric>(bodyMetricEntity, await replace(tx, bodyMetricEntity, id, body, ifMatch, res));
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async delete(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Headers('if-match') ifMatch: string | undefined,
  ): Promise<void> {
    await remove(tx, bodyMetricEntity, id, ifMatch);
  }
}

@Module({ controllers: [BodyMetricsController] })
export class BodyMetricsModule {}
