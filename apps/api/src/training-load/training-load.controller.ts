import { Body, Controller, Delete, Get, Header, HttpCode, Module, Param, Put, Query } from '@nestjs/common';
import {
  type ThresholdOverride,
  ThresholdOverrideUpdate,
  type Thresholds,
  thresholdKeys,
  ThresholdsQuery,
  type TrainingLoad,
  TrainingLoadQuery,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { formBands } from '@enduva/domain';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { plannedLoads } from './forecast.js';
import { requestRecompute } from './activity-load.js';
import { loadSettings, thresholdsOn } from './thresholds.js';

const Day = z.iso.date();

/** A `YYYY-MM-DD` path segment, or `400 bad_request`. */
function dayParam(value: string): string {
  const parsed = Day.safeParse(value);
  if (!parsed.success) throw new ProblemException('bad_request');
  return parsed.data;
}

/** The thresholds of the transaction's user on `date`, and their overrides. */
async function thresholdsView(tx: Transaction, date: string): Promise<Thresholds> {
  const resolved = await thresholdsOn(tx, date);
  const { rows } = await tx.execute<ThresholdOverride>(
    sql`select valid_from::text as "validFrom", hr_max as "hrMax", hr_rest as "hrRest", lthr,
               threshold_speed_mps as "thresholdSpeedMps", css_mps as "cssMps",
               hr_zone_boundaries as "hrZoneBoundaries"
        from app.user_thresholds where user_id = app.current_user_id() and source = 'user' order by valid_from`,
  );
  return {
    date,
    values: {
      hrMax: resolved.hrMax ?? null,
      hrRest: resolved.hrRest ?? null,
      lthr: resolved.lthr ?? null,
      thresholdSpeedMps: resolved.thresholdSpeedMps ?? null,
      cssMps: resolved.cssMps ?? null,
      hrZoneBoundaries: resolved.hrZoneBoundaries ? [...resolved.hrZoneBoundaries] : null,
    },
    estimated: thresholdKeys.filter((key) => resolved.estimated?.includes(key) === true),
    overrides: rows,
  };
}

/**
 * Thresholds and the daily training load (task 1.12b, ADR-0006). The user's overrides apply from their day on and
 * always win over estimates; changing one requests a recompute of the loads and the series from that day on, which the
 * worker runs (src/training-load/recompute.ts).
 */
@Controller()
export class TrainingLoadController {
  /** Health data: `403 consent_required` without consent. */
  @Get('me/thresholds')
  @Header('Cache-Control', 'no-store')
  async thresholds(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<Thresholds> {
    const parsed = ThresholdsQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const today = await tx.execute<{ today: string }>(
      sql`select (now() at time zone time_zone)::date::text as today from app.profiles
          where user_id = app.current_user_id()`,
    );
    return thresholdsView(tx, parsed.data.date ?? today.rows[0]!.today);
  }

  /** Creates or replaces the override starting `validFrom`. Health data: `403 consent_required` without consent. */
  @Put('me/thresholds/:validFrom')
  @Header('Cache-Control', 'no-store')
  async putOverride(
    @RequestTx() tx: Transaction,
    @Param('validFrom') param: string,
    @Body() body: unknown,
  ): Promise<Thresholds> {
    const validFrom = dayParam(param);
    const parsed = ThresholdOverrideUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const { hrMax, hrRest, lthr, thresholdSpeedMps, cssMps, hrZoneBoundaries } = parsed.data;
    const zoneBoundariesSql =
      hrZoneBoundaries == null
        ? sql`null::double precision[]`
        : sql`array[${sql.join(
            hrZoneBoundaries.map((value) => sql`${value}::double precision`),
            sql`, `,
          )}]::double precision[]`;
    if (parsed.data.appleHealth) {
      const days = parsed.data.restingDays;
      if (days) {
        if (days.some((day) => day.date >= validFrom) || new Set(days.map((day) => day.date)).size !== days.length)
          throw new ProblemException('bad_request');
        const { rows } = await tx.execute<{
          day: string;
        }>(sql`insert into app.user_thresholds as t (user_id,source,valid_from,hr_rest)
          select app.current_user_id(), 'apple_health', d.date,d.bpm from jsonb_to_recordset(${JSON.stringify(days)}::jsonb) d(date date,bpm double precision)
          on conflict (user_id,source,valid_from) do update set hr_rest=excluded.hr_rest
          where t.hr_rest is distinct from excluded.hr_rest returning valid_from::text as day`);
        const earliest = rows.map((row) => row.day).sort()[0];
        if (earliest) await requestRecompute(tx, earliest);
        return thresholdsView(tx, validFrom);
      }
      // Keep dated changes only. A stale phone must never replace a manual override.
      await tx.execute(sql`insert into app.user_thresholds (user_id, source, valid_from, hr_zone_boundaries)
        select app.current_user_id(), 'apple_health', ${validFrom}::date, ${zoneBoundariesSql}
        where not exists (select 1 from app.user_thresholds where user_id = app.current_user_id()
          and source = 'user' and valid_from <= ${validFrom}::date and hr_zone_boundaries is not null)
        and (select hr_zone_boundaries from app.user_thresholds where user_id = app.current_user_id()
          and source = 'apple_health' and valid_from <= ${validFrom}::date and hr_zone_boundaries is not null order by valid_from desc limit 1)
          is distinct from ${zoneBoundariesSql}
        on conflict (user_id, source, valid_from) do update set hr_zone_boundaries = excluded.hr_zone_boundaries`);
      return thresholdsView(tx, validFrom);
    }
    await tx.execute(
      sql`insert into app.user_thresholds (user_id, source, valid_from, hr_max, hr_rest, lthr, threshold_speed_mps,
                                           css_mps, hr_zone_boundaries)
          values (app.current_user_id(), 'user', ${validFrom}::date, ${hrMax ?? null}, ${hrRest ?? null},
                  ${lthr ?? null}, ${thresholdSpeedMps ?? null}, ${cssMps ?? null}, ${zoneBoundariesSql})
          on conflict (user_id, source, valid_from) do update set hr_max = excluded.hr_max,
            hr_rest = excluded.hr_rest, lthr = excluded.lthr, threshold_speed_mps = excluded.threshold_speed_mps,
            css_mps = excluded.css_mps, hr_zone_boundaries = excluded.hr_zone_boundaries`,
    );
    await requestRecompute(tx, validFrom);
    return thresholdsView(tx, validFrom);
  }

  /** Removes the override starting `validFrom`; works without consent. `204`, or `404 not_found`. */
  @Delete('me/thresholds/:validFrom')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async deleteOverride(@RequestTx() tx: Transaction, @Param('validFrom') param: string): Promise<void> {
    const validFrom = dayParam(param);
    const { rowCount } = await tx.execute(
      sql`delete from app.user_thresholds
          where user_id = app.current_user_id() and source = 'user' and valid_from = ${validFrom}::date`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
    await requestRecompute(tx, validFrom);
  }

  /** The daily series of the range. Health data: `403 consent_required` without consent. */
  @Get('training-load')
  @Header('Cache-Control', 'no-store')
  async trainingLoad(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<TrainingLoad> {
    const parsed = TrainingLoadQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    // One statement, so the series and the recompute state come from the same snapshot: a worker commit in between
    // can't pair the old series with `pending: false`. Without days in range, the single row has a null date.
    const { rows } = await tx.execute<{
      date: string | null;
      load: number;
      ctl: number;
      atl: number;
      tsb: number;
      pending: boolean;
    }>(
      sql`select d.date::text, d.load, d.ctl, d.atl, d.tsb, p.pending
          from (select exists(select from app.training_load_recompute where user_id = app.current_user_id())
                    or exists(select from app.training_load_rebuild where user_id = app.current_user_id())
                  as pending) p
          left join app.daily_training_load d
            on d.user_id = app.current_user_id()
           and d.date between ${parsed.data.from}::date and ${parsed.data.to}::date
          order by d.date`,
    );
    const days = rows.flatMap(({ date, load, ctl, atl, tsb }) =>
      date === null ? [] : [{ date, load, ctl, atl, tsb }],
    );
    // A switch queues a recompute in the same transaction, so a series still on the old model comes with `pending`.
    const { model } = await loadSettings(tx);
    const pending = rows[0]?.pending === true;
    const future = !pending && days.at(-1)?.date === parsed.data.to ? await plannedLoads(tx, parsed.data.to) : [];
    return { days, pending, model, formBands: formBands(model), ...(future.length ? { plannedLoads: future } : {}) };
  }
}

@Module({ controllers: [TrainingLoadController] })
export class TrainingLoadModule {}
