import { Controller, Get, Header, Module, Query } from '@nestjs/common';
import { type Vo2maxTrend, Vo2maxQuery } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

/**
 * The VO2max trend (task 1.13): per local day the device value (the day's last), else the mean of the day's
 * estimates. An estimate never replaces a device value. Health data: `403 consent_required` without consent.
 */
@Controller()
export class Vo2maxController {
  @Get('vo2max')
  @Header('Cache-Control', 'no-store')
  async trend(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<Vo2maxTrend> {
    const parsed = Vo2maxQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const { from, to } = parsed.data;
    // Local days are at most 14 h off UTC: the instant bounds only narrow the scan to the range.
    const lower = sql`${from}::date - 1`;
    const upper = sql`${to}::date + 2`;
    const { rows } = await tx.execute<Vo2maxTrend['days'][number] & Record<string, unknown>>(
      sql`with device as (
            select distinct on (day) app.local_date(measured_at, time_zone) as day, value
            from app.vo2max_readings
            where user_id = app.current_user_id() and deleted_at is null
              and measured_at >= ${lower} and measured_at < ${upper}
            order by day, measured_at desc
          ), estimated as (
            select app.local_date(a.started_at, a.time_zone) as day, round(avg(e.value)::numeric, 1)::float8 as value
            from app.vo2max_estimates e join app.activities a on a.id = e.activity_id
            where e.user_id = app.current_user_id() and a.deleted_at is null
              and a.started_at >= ${lower} and a.started_at < ${upper}
            group by 1
          )
          select day::text as date, coalesce(d.value, e.value) as value,
                 case when d.day is null then 'estimate' else 'apple_health' end as source
          from device d full join estimated e using (day)
          where day between ${from}::date and ${to}::date
          order by day`,
    );
    return { days: rows };
  }
}

@Module({ controllers: [Vo2maxController] })
export class Vo2maxModule {}
