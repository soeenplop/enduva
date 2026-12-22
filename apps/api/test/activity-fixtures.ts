// Fixtures for the activity suites (task 1.1).
import { randomUUID } from 'node:crypto';

import { type ActivityData, STREAM_FORMAT } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { sql } from 'drizzle-orm';

/**
 * Inserts an activity with a stream row, a load row, a VO2max estimate and an AI analysis, a VO2max reading and an AI
 * usage record, for `userId` as the migration role (`admin`). Synced rows are written as their own user (the stamp
 * trigger), so the claims are set in the same transaction.
 */
export async function seedActivity(admin: Database, userId: string): Promise<string> {
  return admin.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId })}, true)`);
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.activities (id, user_id, sport, started_at, time_zone, duration_s, source)
          values (gen_random_uuid(), ${userId}, 'run', now(), 'Europe/Berlin', 60, 'manual') returning id`,
    );
    const id = rows[0]!.id;
    await tx.execute(
      sql`insert into app.activity_streams (activity_id, user_id, sample_count, duration_s, channels, preview)
          values (${id}, ${userId}, 1, 0, '{}', '{}')`,
    );
    await tx.execute(
      sql`insert into app.activity_load (activity_id, user_id, activity_version, thresholds_version)
          values (${id}, ${userId}, 1, '[]')`,
    );
    // VO2max (task 1.13): the activity's estimate and a synced Apple Health reading.
    await tx.execute(
      sql`insert into app.vo2max_estimates (activity_id, user_id, value, method, activity_version)
          values (${id}, ${userId}, 50, 'acsm_hrr', 1)`,
    );
    await tx.execute(
      sql`insert into app.vo2max_readings (id, user_id, measured_at, time_zone, value, source, external_id)
          values (gen_random_uuid(), ${userId}, now(), 'Europe/Berlin', 51, 'apple_health', gen_random_uuid()::text)`,
    );
    // Body metrics (task 3.3b): a synced HealthKit weight.
    await tx.execute(
      sql`insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source, external_id)
          values (gen_random_uuid(), ${userId}, 'weight', 72.4, now(), 'Europe/Berlin', 'healthkit', gen_random_uuid()::text)`,
    );
    // AI (task 1.9): the activity's analysis and the call that wrote it.
    await tx.execute(
      sql`insert into app.activity_analyses (activity_id, user_id, status, text, prompt, model_id, locale)
          values (${id}, ${userId}, 'ready', 'A steady run.', 'activity-analysis@1', 'fixture-model', 'en')`,
    );
    await tx.execute(
      sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
          values (${userId}, 'activity_analysis', 'activity-analysis@1', 'fixture-model', 100, 20)`,
    );
    // An AI quota an admin set (task 5.3).
    await tx.execute(
      sql`insert into app.ai_quota_overrides (user_id, daily_quota, updated_by) values (${userId}, 30, gen_random_uuid())
          on conflict (user_id) do nothing`,
    );
    // AI food recognition (task 3.8a): a recognised description.
    await tx.execute(
      sql`insert into app.ai_recognitions (user_id, status, photo, input_text, items, questions, prompt, model_id, locale)
          values (${userId}, 'ready', false, 'Porridge', '[]', '[]', 'nutrition-recognition@1', 'fixture-model', 'en')`,
    );
    // The overall analysis (#520): one version.
    await tx.execute(
      sql`insert into app.overall_analyses (user_id, status, output, input_summary, prompt, model_id, locale, completed_at)
          values (${userId}, 'ready', '{"assessment": "Steady.", "risks": [], "focus": "Base.", "training": [], "nutrition": []}',
                  '{"from": "2026-10-15", "to": "2026-12-09", "blocks": [], "dropped": []}', 'overall-analysis@1',
                  'fixture-model', 'en', now())`,
    );
    // The coach chat (#86): a turn with one change.
    await tx.execute(
      sql`with m as (insert into app.coach_messages (user_id, sender, text) values (${userId}, 'user', 'Hi'), (${userId}, 'assistant', 'Hello')
                     returning id, sender)
          insert into app.coach_changes (user_id, message_id, tool, card, rows)
          select ${userId}, id, 'log_estimate', '{"kind": "meal", "action": "created"}', '[]' from m where sender = 'assistant'`,
    );
    return id;
  });
}

/**
 * Inserts a threshold override and a day of the load series (task 1.12b), a nutrition goal (task 3.5), a day of
 * active energy (#496), a medication period (#488) and a training plan with a session (task 4.1) and an adaptation
 * (task 4.5) for `userId` as the
 * migration role.
 */
export async function seedThresholds(admin: Database, userId: string): Promise<void> {
  await admin.execute(
    sql`insert into app.user_thresholds (user_id, source, valid_from, lthr) values (${userId}, 'user', '2026-01-01', 160)`,
  );
  await admin.execute(
    sql`insert into app.nutrition_goals (user_id, goal, pace_kg_per_week, activity_source, activity_level)
        values (${userId}, 'lose', 0.5, 'measure', 'moderate')`,
  );
  await admin.execute(
    sql`insert into app.daily_active_energy (user_id, day, kcal) values (${userId}, '2026-11-30', 540)`,
  );
  await admin.execute(
    sql`insert into app.medication_periods (user_id, substance, start_date, dose_amount, dose_unit, frequency, effect,
                                            effect_value)
        values (${userId}, 'semaglutide', '2026-11-01', 0.25, 'mg', 'weekly', 'fixed', -200)`,
  );
  await admin.execute(
    sql`insert into app.daily_training_load (user_id, date, load, ctl, atl, tsb)
        values (${userId}, '2026-01-01', 40, 1, 5, 0)`,
  );
  await admin.execute(
    sql`with plan as (
          insert into app.training_plans (user_id, name, focus, source, start_date, end_date)
          values (${userId}, 'Base', 'endurance', 'manual', '2026-11-01', '2026-11-28') returning id)
        , session as (
          insert into app.planned_sessions (user_id, plan_id, date, kind, sport)
          select ${userId}, id, '2026-11-03', 'endurance', 'run' from plan)
        insert into app.plan_adaptations (user_id, plan_id, week_start, trigger, status, reasons, volume_percent, max_zone)
        select ${userId}, id, '2026-11-08', 'scheduled', 'applied', '{missed_week}', 60, 2 from plan`,
  );
}

/** A complete, valid activity payload with a fresh external id. */
export const activityData = (overrides: Partial<ActivityData> = {}): ActivityData => ({
  sport: 'run',
  subType: 'trail',
  startedAt: '2026-11-20T07:30:00.000Z',
  timeZone: 'Europe/Berlin',
  durationS: 3600,
  movingTimeS: 3450,
  distanceM: 10_000,
  elevationGainM: 120.5,
  avgHeartRate: 148,
  maxHeartRate: 171,
  avgSpeedMps: 2.9,
  maxSpeedMps: 4.1,
  avgCadence: 172,
  energyKcal: 690,
  rpe: 6,
  title: 'Morning run',
  description: null,
  privateNotes: 'Felt good',
  source: 'healthkit',
  externalId: randomUUID().toUpperCase(),
  device: 'Apple Watch',
  laps: [
    {
      index: 0,
      kind: 'auto_km',
      startOffsetS: 0,
      durationS: 345,
      distanceM: 1000,
      avgHeartRate: 140,
      avgSpeedMps: 2.9,
    },
    {
      index: 1,
      kind: 'auto_km',
      startOffsetS: 345,
      durationS: 350,
      distanceM: 1000,
      avgHeartRate: null,
      avgSpeedMps: null,
    },
  ],
  ...overrides,
});

/** A 1 Hz run heading north at 3 m/s, with a heart-rate dropout. */
export function runStream(samples: number) {
  const time = Array.from({ length: samples }, (_, i) => i);
  return {
    format: STREAM_FORMAT,
    time,
    lat: time.map((t) => 52.5 + (t * 3) / 111_195),
    lng: time.map(() => 13.4),
    distance: time.map((t) => t * 3),
    heartRate: time.map((t) => (t % 100 === 7 ? null : 120 + (t % 30))),
  };
}

/**
 * Inserts a routine folder, a routine and a workout with one exercise and set, its load row and its AI analysis for
 * `userId` as the migration role (tasks 2.2, 2.12, #520). Synced rows, so written as their own user like `seedActivity`.
 */
export async function seedStrength(admin: Database, userId: string): Promise<void> {
  await admin.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId })}, true)`);
    const [folder, routine, workout, exercise] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await tx.execute(sql`insert into app.routine_folders (id, user_id, name) values (${folder}, ${userId}, 'Push')`);
    await tx.execute(
      sql`insert into app.routines (id, user_id, folder_id, name) values (${routine}, ${userId}, ${folder}, 'Push A')`,
    );
    await tx.execute(
      sql`insert into app.workouts (id, user_id, routine_id, title, started_at, time_zone, source, recording_mode,
            healthkit_save_owner)
          values (${workout}, ${userId}, ${routine}, 'Push A', now(), 'Europe/Berlin', 'web', 'none', 'none')`,
    );
    await tx.execute(
      sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
          values (${exercise}, ${userId}, ${workout}, gen_random_uuid(), 0)`,
    );
    await tx.execute(
      sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps)
          values (gen_random_uuid(), ${userId}, ${exercise}, 0, 'normal', 60, 5)`,
    );
    // Its training load (task 2.12): in progress and unrated, so no load.
    await tx.execute(
      sql`insert into app.workout_load (workout_id, user_id, workout_version, local_date)
          values (${workout}, ${userId}, 1, current_date)`,
    );
    // Its AI analysis (#520).
    await tx.execute(
      sql`insert into app.workout_analyses (workout_id, user_id, status, text, prompt, model_id, locale)
          values (${workout}, ${userId}, 'ready', 'Solid pressing.', 'workout-analysis@1', 'fixture-model', 'en')`,
    );
  });
}

/**
 * Inserts a custom food, a diary entry logging it, a water entry, a favourite, and a recipe with a dish cooked from it
 * for `userId` as the migration role (tasks 3.3, 3.9). Synced rows, so written as their own user like `seedStrength`.
 */
export async function seedDiary(admin: Database, userId: string): Promise<void> {
  await admin.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId })}, true)`);
    const food = randomUUID();
    await tx.execute(
      sql`insert into app.custom_foods (id, user_id, name, basis, nutrients, origin)
          values (${food}, ${userId}, 'Granola', 'g', '{"energyKcal":450}', 'manual')`,
    );
    await tx.execute(
      sql`insert into app.diary_entries (id, user_id, date, meal, food_source, food_ref, name, amount, amount_unit,
            nutrients, source)
          values (gen_random_uuid(), ${userId}, '2026-11-02', 'breakfast', 'custom', ${food}, 'Granola', 60, 'g',
            '{"energyKcal":270}', 'manual')`,
    );
    await tx.execute(
      sql`insert into app.water_entries (id, user_id, date, amount_ml) values (gen_random_uuid(), ${userId}, '2026-11-02', 500)`,
    );
    await tx.execute(
      sql`insert into app.favourite_foods (id, user_id, food_source, food_ref, name)
          values (gen_random_uuid(), ${userId}, 'custom', ${food}, 'Granola')`,
    );
    const recipe = randomUUID();
    const ingredients = JSON.stringify([
      {
        foodSource: 'custom',
        foodRef: food,
        name: 'Granola',
        amount: 60,
        amountUnit: 'g',
        nutrients: { energyKcal: 270 },
      },
    ]);
    await tx.execute(
      sql`insert into app.recipes (id, user_id, name, ingredients, servings)
          values (${recipe}, ${userId}, 'Müsli', ${ingredients}, 1)`,
    );
    await tx.execute(
      sql`insert into app.dishes (id, user_id, recipe_id, name, ingredients, servings, cooked_on)
          values (gen_random_uuid(), ${userId}, ${recipe}, 'Müsli', ${ingredients}, 1, '2026-11-02')`,
    );
  });
}
