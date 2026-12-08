import { Body, Controller, Delete, Get, Header, HttpCode, Module, Put, Query } from '@nestjs/common';
import {
  type NutritionGoal,
  NutritionGoalData,
  type NutritionTargetInput,
  type NutritionTargets,
  NutritionTargetsQuery,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  activeMedicationPeriod,
  DEFAULT_MACRO_SPLIT,
  dailyTarget,
  macroTargets,
  type NutritionGoal as DomainGoal,
  type Sex,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { MedicationsController, medicationEffect, readMedicationPeriods } from './medications.controller.js';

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

/**
 * UTC bounds around a local day that hold for every offset (−12 h to +14 h, padded to ±14 h), independent of the
 * session time zone: they only narrow the index scan, the exact check is each record's own local day.
 */
const dayStartUtc = (day: string) => sql`((${day}::date::timestamp - interval '14 hours') at time zone 'UTC')`;
const dayEndUtc = (day: string) => sql`((${day}::date::timestamp + interval '38 hours') at time zone 'UTC')`;

/** The latest live value of a body metric whose local day is on or before `day`. */
const latestMetric = (kind: 'weight' | 'body_fat', day: string) =>
  sql`(select m.value from app.body_metrics m
       where m.deleted_at is null and m.kind = ${kind} and m.measured_at < ${dayEndUtc(day)}
         and app.local_date(m.measured_at, m.time_zone) <= ${day}::date
       order by m.measured_at desc, m.id limit 1)`;

/** Live records of `table` whose local day is `day`. */
const onDay = (day: string) =>
  sql`t.deleted_at is null and t.energy_kcal is not null
      and t.started_at >= ${dayStartUtc(day)} and t.started_at < ${dayEndUtc(day)}
      and app.local_date(t.started_at, t.time_zone) = ${day}::date`;

/**
 * Active energy of the day's strength workouts and activities. A HealthKit activity that is the same HealthKit
 * workout as a strength workout (its external id is the workout's HealthKit UUID) counts once, as the workout.
 */
const trainingOn = (day: string) =>
  sql`select t.energy_kcal::float8 as kcal from app.workouts t where ${onDay(day)}
      union all
      select t.energy_kcal::float8 as kcal from app.activities t where ${onDay(day)}
        and not (t.source = 'healthkit' and exists (
          select from app.workouts w
          where w.deleted_at is null and w.healthkit_workout_uuid::text = lower(t.external_id)))`;

/**
 * Nutrition goal and daily targets (task 3.5). The goal is one row per user, REST only. The targets are computed per
 * request with the domain's `dailyTarget` (task 3.4) from the goal, the profile, the latest weight and body fat on or
 * before the day, the day's training energy (activities and strength workouts) and the effect of the medication
 * period active on the day (#488). Health data: setting the goal and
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
    const { rows: sessions } = await tx.execute<{ kcal: number }>(trainingOn(date));
    const trainingKcal = sessions.map((row) => row.kcal);
    const medication = activeMedicationPeriod(
      await readMedicationPeriods(
        tx,
        sql`start_date <= ${date}::date and (end_date is null or end_date >= ${date}::date)`,
      ),
      date,
    );

    const missing: NutritionTargetInput[] = [];
    if (goal === undefined) missing.push('goal');
    if (profile.birthDate === null) missing.push('birth_date');
    if (profile.heightCm === null) missing.push('height');
    if (weightKg === null) missing.push('weight');

    const base = {
      date,
      missing,
      weightKg,
      bodyFatPercent,
      trainingSessions: trainingKcal.length,
      ...(medication === undefined ? {} : { medication }),
    };
    if (goal === undefined || profile.birthDate === null || profile.heightCm === null || weightKg === null) return base;

    const goalInput = domainGoal(goal);
    const target = dailyTarget(
      {
        sex: profile.sex,
        weightKg,
        heightCm: profile.heightCm,
        ageYears: ageOn(profile.birthDate, date),
        bodyFatFraction: bodyFatPercent === null ? null : bodyFatPercent / 100,
      },
      goalInput,
      trainingKcal,
      medication === undefined ? undefined : medicationEffect(medication),
    );
    const training = trainingKcal.reduce((sum, kcal) => sum + kcal, 0);
    // The parts are rounded and the total is their sum, so the reported numbers add up exactly; the macros are split
    // from that total and rounded down, so they never exceed it either.
    const baseKcal = Math.round(target.baseKcal);
    const medicationKcal = baseKcal - Math.round(target.baseKcal - target.medicationKcal);
    const trainingKcalAdded = Math.round(target.trainingKcalAdded);
    const totalKcal = baseKcal + trainingKcalAdded;
    const macros = macroTargets(totalKcal, weightKg, goalInput.macroSplit);
    return {
      ...base,
      target: {
        totalKcal,
        baseKcal,
        medicationKcal,
        bmrKcal: Math.round(target.bmrKcal),
        trainingKcal: Math.round(training),
        trainingKcalAdded,
        proteinG: Math.floor(macros.proteinG),
        fatG: Math.floor(macros.fatG),
        carbsG: Math.floor(macros.carbsG),
        proteinCapped: macros.proteinCapped,
      },
    };
  }
}

@Module({ controllers: [NutritionController, MedicationsController] })
export class NutritionModule {}
