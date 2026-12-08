import { Body, Controller, Delete, Get, Header, HttpCode, Module, Put, Query } from '@nestjs/common';
import {
  DailyActiveEnergyUpload,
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
  activitySource: NutritionGoal['activitySource'];
  activityLevel: NutritionGoal['activityLevel'];
  activeEnergyShare: number;
  activeEnergyWindowDays: number;
  proteinGPerKg: number | null;
  fatShare: number | null;
  updatedAt: string;
};

const goalColumns = sql`goal, pace_kg_per_week as "paceKgPerWeek", activity_source as "activitySource",
  activity_level as "activityLevel", active_energy_share as "activeEnergyShare",
  active_energy_window_days as "activeEnergyWindowDays", protein_g_per_kg as "proteinGPerKg", fat_share as "fatShare", to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"`;

async function readGoal(tx: Transaction): Promise<GoalRow | undefined> {
  const { rows } = await tx.execute<GoalRow>(
    sql`select ${goalColumns} from app.nutrition_goals where user_id = app.current_user_id()`,
  );
  return rows[0];
}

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
    activitySource: row.activitySource,
    activityLevel: row.activityLevel,
    activeEnergyShare: row.activeEnergyShare,
    activeEnergyWindowDays: row.activeEnergyWindowDays,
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
 * UTC bound after a local day that holds for every offset (up to +14 h, padded to 38 h after the day's UTC start),
 * independent of the session time zone: it only narrows the index scan, the exact check is each record's local day.
 */
const dayEndUtc = (day: string) => sql`((${day}::date::timestamp + interval '38 hours') at time zone 'UTC')`;

/** The latest live value of a body metric whose local day is on or before `day`. */
const latestMetric = (kind: 'weight' | 'body_fat', day: string) =>
  sql`(select m.value from app.body_metrics m
       where m.deleted_at is null and m.kind = ${kind} and m.measured_at < ${dayEndUtc(day)}
         and app.local_date(m.measured_at, m.time_zone) <= ${day}::date
       order by m.measured_at desc, m.id limit 1)`;

/** The stored daily active energy of `day` and the `windowDays − 1` days before it, `day` first; null without data. */
async function activeEnergyWindow(tx: Transaction, day: string, windowDays: number): Promise<(number | null)[]> {
  const { rows } = await tx.execute<{ kcal: number | null }>(
    sql`select e.kcal from generate_series(0, ${windowDays - 1}) as d(i)
        left join app.daily_active_energy e
          on e.user_id = app.current_user_id() and e.day = ${day}::date - d.i
        order by d.i`,
  );
  return rows.map((row) => row.kcal);
}

/**
 * Nutrition goal and daily targets (task 3.5). The goal is one row per user, REST only. The targets are computed per
 * request with the domain's `dailyTarget` (task 3.4) from the goal, the profile, the latest weight and body fat on or
 * before the day, the measured daily active energy of the goal's window when it measures (#496) and the effect of the
 * medication period active on the day (#488). Health data: setting the goal, storing active energy and reading the
 * targets need an active `health_data` consent; reading and removing the goal don't.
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
    const activeKcal =
      goal?.activitySource === 'measure' ? await activeEnergyWindow(tx, date, goal.activeEnergyWindowDays) : [];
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
      // Deprecated (#496): app versions before it require it.
      trainingSessions: 0,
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
      activeKcal,
      medication === undefined ? undefined : medicationEffect(medication),
    );
    // The total is rounded first and the medication change is reported against the rounded unadjusted total, so the
    // numbers add up; the macros are split from that total and rounded down, so they never exceed it either.
    const totalKcal = Math.round(target.totalKcal);
    const medicationKcal = totalKcal - Math.round(target.totalKcal - target.medicationKcal);
    const macros = macroTargets(totalKcal, weightKg, goalInput.macroSplit);
    const active = target.activeEnergy;
    // Deprecated fields for app versions before #496, which require them: the credited measured energy takes the place
    // of the training energy added, and the parts still add up to the total.
    const trainingKcalAdded = active === undefined ? 0 : Math.round(active.creditedKcal);
    return {
      ...base,
      ...(active === undefined
        ? {}
        : {
            activeEnergy: {
              windowDays: active.windowDays,
              daysWithData: active.daysWithData,
              todayKcal: activeKcal[0] == null ? null : Math.round(activeKcal[0]),
              averageKcal: active.averageKcal === null ? null : Math.round(active.averageKcal),
              share: goal.activeEnergyShare,
              creditedKcal: Math.round(active.creditedKcal),
            },
          }),
      target: {
        totalKcal,
        medicationKcal,
        bmrKcal: Math.round(target.bmrKcal),
        tdeeKcal: Math.round(target.tdeeKcal),
        baseKcal: totalKcal - trainingKcalAdded,
        trainingKcal: active === undefined ? 0 : Math.round(active.averageKcal ?? 0),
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
