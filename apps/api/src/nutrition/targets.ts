// Daily nutrition targets (task 3.5): computed per call with the domain's `dailyTarget` (task 3.4) from the goal, the
// profile, the latest weight and body fat on or before the day, the measured daily active energy of the goal's window
// when it measures (#496) and the effect of the medication period active on the day (#488). Shared by
// `GET /v1/nutrition/targets` and the AI context (src/ai/context/nutrition.ts).
import type { NutritionGoal, NutritionTargetInput, NutritionTargets } from '@enduva/contracts';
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

import { medicationEffect, readMedicationPeriods } from './medications.controller.js';

export type GoalRow = {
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

export async function readGoal(tx: Transaction): Promise<GoalRow | undefined> {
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

/** Activity includes the target day. Resting energy uses only available totals from the preceding seven dates. */
async function energyWindow(tx: Transaction, day: string, windowDays: number) {
  const { rows } = await tx.execute<{ kcal: number | null; resting: number | null }>(
    sql`select e.kcal, e.resting_kcal as resting from generate_series(0, 7) as d(i)
        left join app.daily_active_energy e
          on e.user_id = app.current_user_id() and e.day = ${day}::date - d.i
        order by d.i`,
  );
  const rest = rows.slice(1).flatMap((row) => (row.resting === null ? [] : [row.resting]));
  return {
    active: rows.slice(0, windowDays).map((row) => row.kcal),
    resting: rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : undefined,
  };
}

/** The transaction user's targets on `date` (`YYYY-MM-DD`). Throws if the user has no profile. */
export async function nutritionTargetsOn(tx: Transaction, date: string): Promise<NutritionTargets> {
  const { rows: profiles } = await tx.execute<{
    sex: Sex | null;
    birthDate: string | null;
    heightCm: number | null;
  }>(
    sql`select sex, birth_date::text as "birthDate", height_cm::float8 as "heightCm"
          from app.profiles where user_id = app.current_user_id()`,
  );
  const profile = profiles[0];
  if (profile === undefined) throw new Error('No profile');
  const goal = await readGoal(tx);
  const { rows: body } = await tx.execute<{ weightKg: number | null; bodyFatPercent: number | null }>(
    sql`select ${latestMetric('weight', date)} as "weightKg", ${latestMetric('body_fat', date)} as "bodyFatPercent"`,
  );
  const { weightKg, bodyFatPercent } = body[0]!;
  const energy =
    goal?.activitySource === 'measure' ? await energyWindow(tx, date, goal.activeEnergyWindowDays) : undefined;
  const activeKcal = energy?.active ?? [];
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
    // Deprecated (#496): installed app builds still require it (#515).
    trainingSessions: 0,
    ...(medication === undefined ? {} : { medication }),
  };
  if (goal === undefined || profile.birthDate === null || profile.heightCm === null || weightKg === null) return base;

  const goalInput = domainGoal(goal);
  const bodyInput = {
    sex: profile.sex,
    weightKg,
    heightCm: profile.heightCm,
    ageYears: ageOn(profile.birthDate, date),
    bodyFatFraction: bodyFatPercent === null ? null : bodyFatPercent / 100,
  };
  const target = dailyTarget(
    bodyInput,
    goalInput,
    activeKcal,
    medication === undefined ? undefined : medicationEffect(medication),
    energy?.resting,
  );
  // The total is rounded first and the medication change is reported against the rounded unadjusted total, so the
  // numbers add up; the macros are split from that total and rounded down, so they never exceed it either.
  const totalKcal = Math.round(target.totalKcal);
  const unadjustedKcal = Math.round(target.unadjustedKcal);
  const medicationKcal = totalKcal - unadjustedKcal;
  // The breakdown's parts are rounded so they add up to the rounded TDEE and the rounded unadjusted total.
  const tdeeKcal = Math.round(target.tdeeKcal);
  const basisKcal = Math.round(target.basisKcal);
  const floorApplied = target.tdeeKcal + target.goalKcal < target.floorKcal;
  // A floor that raised the total by less than the rounding would show as a negative step: its rounding difference
  // goes into the goal delta instead (#655).
  const floorRoundsBelowZero = unadjustedKcal - tdeeKcal - Math.round(target.goalKcal) < 0;
  const goalKcal = floorApplied && !floorRoundsBelowZero ? Math.round(target.goalKcal) : unadjustedKcal - tdeeKcal;
  const macros = macroTargets(totalKcal, weightKg, goalInput.macroSplit);
  const active = target.activeEnergy;
  // Deprecated fields that installed app builds still require (#515): the credited measured energy takes the place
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
      ...(energy?.resting === undefined ? {} : { restingKcal: Math.round(energy.resting) }),
      tdeeKcal,
      baseKcal: totalKcal - trainingKcalAdded,
      trainingKcal: active === undefined ? 0 : Math.round(active.averageKcal ?? 0),
      trainingKcalAdded,
      proteinG: Math.floor(macros.proteinG),
      fatG: Math.floor(macros.fatG),
      carbsG: Math.floor(macros.carbsG),
      proteinCapped: macros.proteinCapped,
      breakdown: {
        bmr: {
          formula: target.bmrFormula,
          sex: bodyInput.sex,
          weightKg,
          heightCm: bodyInput.heightCm,
          ageYears: bodyInput.ageYears,
          bodyFatPercent: target.bmrFormula === 'katch_mcardle' ? bodyFatPercent : null,
        },
        activity: {
          source: goal.activitySource,
          level: goal.activitySource === 'estimate' ? goal.activityLevel : null,
          basis: energy?.resting === undefined ? 'bmr' : 'resting',
          basisKcal,
          factor: target.activityFactor,
          addedKcal: tdeeKcal - basisKcal,
        },
        goal: {
          goal: goal.goal,
          paceKgPerWeek: goal.goal === 'maintain' ? 0 : goal.paceKgPerWeek,
          kcal: goalKcal,
        },
        floor: { kcal: Math.round(target.floorKcal), addedKcal: unadjustedKcal - tdeeKcal - goalKcal },
      },
    },
  };
}
