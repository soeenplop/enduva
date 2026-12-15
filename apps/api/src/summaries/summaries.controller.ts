import { Controller, Get, Header, Module, Query } from '@nestjs/common';
import { type WeeklySummary, WeeklySummaryQuery } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { readWeeklySummary } from './weekly.js';

/** The weekly summary (task 4.7): computed on request from health data, so it needs the `health_data` consent. */
@Controller('summaries')
export class SummariesController {
  @Get('weekly')
  @Header('Cache-Control', 'no-store')
  async weekly(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<WeeklySummary> {
    const parsed = WeeklySummaryQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    return readWeeklySummary(tx, parsed.data.week);
  }
}

@Module({ controllers: [SummariesController] })
export class SummariesModule {}
