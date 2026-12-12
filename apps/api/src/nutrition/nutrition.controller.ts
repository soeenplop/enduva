import { Body, Controller, Delete, Get, Header, HttpCode, Module, Put, Query } from '@nestjs/common';
import {
  DailyActiveEnergyUpload,
  type NutritionGoal,
  NutritionGoalData,
  type NutritionTargets,
  NutritionTargetsQuery,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { MedicationsController } from './medications.controller.js';
import { nutritionTargetsOn, readGoal } from './targets.js';

/**
 * The pre-#496 columns for an API version still running during the rollout (expand step; the contract step drops
 * them): estimate is `off`, measure is `full` at share 1 and `partial` with the share otherwise.
 */
export function legacyGoalColumns(goal: Pick<NutritionGoalData, 'activitySource' | 'activeEnergyShare'>): {
  dynamicMode: 'off' | 'partial' | 'full';
  trainingEnergyFactor: number | null;
} {
  if (goal.activitySource === 'estimate') return { dynamicMode: 'off', trainingEnergyFactor: null };
  return {
    dynamicMode: goal.activeEnergyShare === 1 ? 'full' : 'partial',
    trainingEnergyFactor: goal.activeEnergyShare,
  };
}

/**
 * Nutrition goal and daily targets (task 3.5). The goal is one row per user, REST only. The targets are computed per
 * request (targets.ts). Health data: reading and setting the goal, storing active energy and reading
 * the targets need an active `health_data` consent; removing the goal doesn't.
 */
@Controller('nutrition')
export class NutritionController {
  @Get('goal')
  @Header('Cache-Control', 'no-store')
  async goal(@RequestTx() tx: Transaction): Promise<NutritionGoal> {
    await assertHealthDataConsent(tx);
    const goal = await readGoal(tx);
    if (goal === undefined) throw new ProblemException('not_found');
    return goal;
  }

  @Put('goal')
  @Header('Cache-Control', 'no-store')
  async putGoal(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<NutritionGoal> {
    const parsed = NutritionGoalData.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    const g = parsed.data;
    const legacy = legacyGoalColumns(g);
    await tx.execute(
      sql`insert into app.nutrition_goals (user_id, goal, pace_kg_per_week, activity_source, activity_level,
                                           active_energy_share, active_energy_window_days, protein_g_per_kg, fat_share,
                                           dynamic_mode, training_energy_factor)
          values (app.current_user_id(), ${g.goal}, ${g.paceKgPerWeek}, ${g.activitySource}, ${g.activityLevel},
                  ${g.activeEnergyShare}, ${g.activeEnergyWindowDays}, ${g.proteinGPerKg}, ${g.fatShare},
                  ${legacy.dynamicMode}, ${legacy.trainingEnergyFactor})
          on conflict (user_id) do update set goal = excluded.goal, pace_kg_per_week = excluded.pace_kg_per_week,
            activity_source = excluded.activity_source, activity_level = excluded.activity_level,
            active_energy_share = excluded.active_energy_share,
            active_energy_window_days = excluded.active_energy_window_days,
            protein_g_per_kg = excluded.protein_g_per_kg, fat_share = excluded.fat_share,
            dynamic_mode = excluded.dynamic_mode, training_energy_factor = excluded.training_energy_factor`,
    );
    return (await readGoal(tx))!;
  }

  @Delete('goal')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async deleteGoal(@RequestTx() tx: Transaction): Promise<void> {
    const { rowCount } = await tx.execute(sql`delete from app.nutrition_goals where user_id = app.current_user_id()`);
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }

  @Put('active-energy')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async putActiveEnergy(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<void> {
    const parsed = DailyActiveEnergyUpload.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);
    await tx.execute(
      sql`insert into app.daily_active_energy (user_id, day, kcal)
          select app.current_user_id(), d.date, d.kcal
          from jsonb_to_recordset(${JSON.stringify(parsed.data.days)}::jsonb) as d(date date, kcal float8)
          on conflict (user_id, day) do update set kcal = excluded.kcal
            where app.daily_active_energy.kcal is distinct from excluded.kcal`,
    );
  }

  @Get('targets')
  @Header('Cache-Control', 'no-store')
  async targets(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<NutritionTargets> {
    const parsed = NutritionTargetsQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);

    const { rows } = await tx.execute<{ today: string }>(
      sql`select (now() at time zone time_zone)::date::text as today
          from app.profiles where user_id = app.current_user_id()`,
    );
    const today = rows[0]?.today;
    if (today === undefined) throw new ProblemException('unauthorized');
    return nutritionTargetsOn(tx, parsed.data.date ?? today);
  }
}

@Module({ controllers: [NutritionController, MedicationsController] })
export class NutritionModule {}
