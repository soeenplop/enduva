import { Body, Controller, Delete, Get, Header, HttpCode, Module, Put, Query } from '@nestjs/common';
import {
  type NutritionGoal,
  NutritionGoalData,
  type NutritionTargetInput,
  type NutritionTargets,
  NutritionTargetsQuery,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { DEFAULT_MACRO_SPLIT, dailyTarget, type NutritionGoal as DomainGoal, type Sex } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

type GoalRow = {
  goal: NutritionGoal['goal'];
  paceKgPerWeek: number;
  activityLevel: NutritionGoal['activityLevel'];
  dynamicMode: NutritionGoal['dynamicMode'];
  trainingEnergyFactor: number | null;
  proteinGPerKg: number | null;
  fatShare: number | null;
  updatedAt: string;
};

const goalColumns = sql`goal, pace_kg_per_week as "paceKgPerWeek", activity_level as "activityLevel",
  dynamic_mode as "dynamicMode", training_energy_factor as "trainingEnergyFactor", protein_g_per_kg as "proteinGPerKg",
  fat_share as "fatShare", to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"`;

async function readGoal(tx: Transaction): Promise<GoalRow | undefined> {
  const { rows } = await tx.execute<GoalRow>(
    sql`select ${goalColumns} from app.nutrition_goals where user_id = app.current_user_id()`,
  );
  return rows[0];
}

/** Full years between a `YYYY-MM-DD` birth date and a day. */
export function ageOn(birthDate: string, day: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** The domain goal of a stored one: null optional fields use the domain's defaults. */
function domainGoal(row: GoalRow): DomainGoal {
  return {
    goal: row.goal,
    paceKgPerWeek: row.paceKgPerWeek,
    activityLevel: row.activityLevel,
    dynamicMode: row.dynamicMode,
    ...(row.trainingEnergyFactor === null ? {} : { trainingEnergyFactor: row.trainingEnergyFactor }),
    ...(row.proteinGPerKg === null && row.fatShare === null
      ? {}
      : {
          macroSplit: {
            proteinGPerKg: row.proteinGPerKg ?? DEFAULT_MACRO_SPLIT.proteinGPerKg,
            fatShare: row.fatShare ?? DEFAULT_MACRO_SPLIT.fatShare,
          },
        }),
  };
}

/** The latest live value of a body metric whose local day is on or before `day`. */
const latestMetric = (kind: 'weight' | 'body_fat', day: string) =>
  sql`(select m.value from app.body_metrics m
       where m.deleted_at is null and m.kind = ${kind} and m.measured_at < ${day}::date + 2
         and app.local_date(m.measured_at, m.time_zone) <= ${day}::date
       order by m.measured_at desc, m.id limit 1)`;

/** Active energy of the day's live activities and strength workouts, by their local day. */
const trainingOn = (table: 'activities' | 'workouts', day: string) =>
  sql`select t.energy_kcal::float8 as kcal from ${sql.raw(`app.${table}`)} t
      where t.deleted_at is null and t.energy_kcal is not null
        and t.started_at >= ${day}::date - 1 and t.started_at < ${day}::date + 2
        and app.local_date(t.started_at, t.time_zone) = ${day}::date`;

/**
 * Nutrition goal and daily targets (task 3.5). The goal is one row per user, REST only. The targets are computed per
 * request with the domain's `dailyTarget` (task 3.4) from the goal, the profile, the latest weight and body fat on or
 * before the day and the day's training energy (activities and strength workouts). Health data: setting the goal and
 * reading the targets need an active `health_data` consent; reading and removing the goal don't.
 */
@Controller('nutrition')
export class NutritionController {
  @Get('goal')
  @Header('Cache-Control', 'no-store')
  async goal(@RequestTx() tx: Transaction): Promise<NutritionGoal> {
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
    await tx.execute(
      sql`insert into app.nutrition_goals (user_id, goal, pace_kg_per_week, activity_level, dynamic_mode,
                                           training_energy_factor, protein_g_per_kg, fat_share)
          values (app.current_user_id(), ${g.goal}, ${g.paceKgPerWeek}, ${g.activityLevel}, ${g.dynamicMode},
                  ${g.trainingEnergyFactor}, ${g.proteinGPerKg}, ${g.fatShare})
          on conflict (user_id) do update set goal = excluded.goal, pace_kg_per_week = excluded.pace_kg_per_week,
            activity_level = excluded.activity_level, dynamic_mode = excluded.dynamic_mode,
            training_energy_factor = excluded.training_energy_factor, protein_g_per_kg = excluded.protein_g_per_kg,
            fat_share = excluded.fat_share`,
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

  @Get('targets')
  @Header('Cache-Control', 'no-store')
  async targets(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<NutritionTargets> {
    const parsed = NutritionTargetsQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await assertHealthDataConsent(tx);

    const { rows: profiles } = await tx.execute<{
      today: string;
      sex: Sex | null;
      birthDate: string | null;
      heightCm: number | null;
    }>(
      sql`select (now() at time zone time_zone)::date::text as today, sex, birth_date::text as "birthDate",
                 height_cm::float8 as "heightCm"
          from app.profiles where user_id = app.current_user_id()`,
    );
    const profile = profiles[0];
    if (profile === undefined) throw new ProblemException('unauthorized');
    const date = parsed.data.date ?? profile.today;

    const goal = await readGoal(tx);
    const { rows: body } = await tx.execute<{ weightKg: number | null; bodyFatPercent: number | null }>(
      sql`select ${latestMetric('weight', date)} as "weightKg", ${latestMetric('body_fat', date)} as "bodyFatPercent"`,
    );
    const { weightKg, bodyFatPercent } = body[0]!;
    const { rows: sessions } = await tx.execute<{ kcal: number }>(
      sql`${trainingOn('activities', date)} union all ${trainingOn('workouts', date)}`,
    );
    const trainingKcal = sessions.map((row) => row.kcal);

    const missing: NutritionTargetInput[] = [];
    if (goal === undefined) missing.push('goal');
    if (profile.birthDate === null) missing.push('birth_date');
    if (profile.heightCm === null) missing.push('height');
    if (weightKg === null) missing.push('weight');

    const base = { date, missing, weightKg, bodyFatPercent, trainingSessions: trainingKcal.length };
    if (goal === undefined || profile.birthDate === null || profile.heightCm === null || weightKg === null)
      return { ...base, target: null };

    const target = dailyTarget(
      {
        sex: profile.sex,
        weightKg,
        heightCm: profile.heightCm,
        ageYears: ageOn(profile.birthDate, date),
        bodyFatFraction: bodyFatPercent === null ? null : bodyFatPercent / 100,
      },
      domainGoal(goal),
      trainingKcal,
    );
    const training = trainingKcal.reduce((sum, kcal) => sum + kcal, 0);
    return {
      ...base,
      target: {
        totalKcal: Math.round(target.totalKcal),
        baseKcal: Math.round(target.baseKcal),
        bmrKcal: Math.round(target.bmrKcal),
        trainingKcal: Math.round(training),
        trainingKcalAdded: Math.round(target.trainingKcalAdded),
        // Rounded down, so the rounded macros never exceed the rounded total either.
        proteinG: Math.floor(target.proteinG),
        fatG: Math.floor(target.fatG),
        carbsG: Math.floor(target.carbsG),
        proteinCapped: target.proteinCapped,
      },
    };
  }
}

@Module({ controllers: [NutritionController] })
export class NutritionModule {}
