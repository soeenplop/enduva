import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { type MedicationPeriod, MedicationPeriodData, type MedicationPeriodList } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import type { MedicationEffect } from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

const periodColumns = sql`id, substance, custom_substance as "customSubstance", start_date::text as "startDate",
  end_date::text as "endDate", dose_amount as "doseAmount", dose_unit as "doseUnit", frequency, effect,
  effect_value as "effectValue",
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt",
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"`;

/**
 * The user's medication periods matching `where`, newest start first and, on the same start day, the most recently
 * changed first (the one `activeMedicationPeriod` picks).
 */
export async function readMedicationPeriods(tx: Transaction, where: SQL = sql`true`): Promise<MedicationPeriod[]> {
  const { rows } = await tx.execute<MedicationPeriod>(
    sql`select ${periodColumns} from app.medication_periods
        where user_id = app.current_user_id() and ${where}
        order by start_date desc, updated_at desc, created_at desc, id`,
  );
  return rows;
}

/** The domain effect of a stored period. */
export function medicationEffect(period: MedicationPeriod): MedicationEffect {
  if (period.effect === 'fixed') return { kind: 'fixed', kcalPerDay: period.effectValue ?? 0 };
  if (period.effect === 'percent') return { kind: 'percent', percent: period.effectValue ?? 0 };
  return { kind: 'none' };
}

/**
 * Medication periods (#488): GLP-1 and similar medication with the effect on the kcal target the user chose for it.
 * REST only, not synced. Special-category health data: adding and changing a period need an active `health_data`
 * consent, and so does reading them, like the goal; removing doesn't. The targets apply the period active on the day.
 */
@Controller('nutrition/medications')
export class MedicationsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<MedicationPeriodList> {
    await assertHealthDataConsent(tx);
    return { items: await readMedicationPeriods(tx) };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<MedicationPeriod> {
    const parsed = MedicationPeriodData.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const p = parsed.data;
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.medication_periods (user_id, substance, custom_substance, start_date, end_date, dose_amount,
                                              dose_unit, frequency, effect, effect_value)
          values (app.current_user_id(), ${p.substance}, ${p.customSubstance}, ${p.startDate}, ${p.endDate},
                  ${p.doseAmount}, ${p.doseUnit}, ${p.frequency}, ${p.effect}, ${p.effectValue})
          returning id`,
    );
    return (await readMedicationPeriods(tx, sql`id = ${rows[0]!.id}`))[0]!;
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store')
  async replace(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<MedicationPeriod> {
    const parsed = MedicationPeriodData.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const p = parsed.data;
    const { rowCount } = await tx.execute(
      sql`update app.medication_periods set substance = ${p.substance}, custom_substance = ${p.customSubstance},
            start_date = ${p.startDate}, end_date = ${p.endDate}, dose_amount = ${p.doseAmount},
            dose_unit = ${p.doseUnit}, frequency = ${p.frequency}, effect = ${p.effect},
            effect_value = ${p.effectValue}
          where id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
    return (await readMedicationPeriods(tx, sql`id = ${id}`))[0]!;
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const { rowCount } = await tx.execute(
      sql`delete from app.medication_periods where id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }
}
