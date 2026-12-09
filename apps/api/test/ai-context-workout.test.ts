// The workout blocks of an AI context (#520, src/ai/context/workout.ts) and the recent-endurance block, each from its
// rows: per-exercise sets, records, rest, progression, muscle volume and balance.
import type { Transaction } from '@enduva/db';
import { describe, expect, it } from 'vitest';

import { recentEndurance } from '../src/ai/context/recent-endurance.js';
import { type StoredWorkout, WORKOUT_MAX_SETS, workoutBlocks } from '../src/ai/context/workout.js';

/** A transaction that answers each statement with the next row set, and keeps the statements' SQL. */
function fakeTx(...results: unknown[][]): Transaction & { sql: string[] } {
  const tx = {
    sql: [] as string[],
    execute: async (query: { queryChunks: unknown[] }) => {
      tx.sql.push(JSON.stringify(query.queryChunks));
      return { rows: results.shift() ?? [] };
    },
  };
  return tx as unknown as Transaction & { sql: string[] };
}

const WORKOUT: StoredWorkout = {
  started_at: '2026-12-08T17:00:00.000Z',
  duration_min: 61.6,
  rpe: 8,
  load: 52.34,
  avg_heart_rate: 118.4,
  max_heart_rate: 160,
  energy_kcal: 402.2,
};

const at = (minute: number, second = 0) =>
  new Date(Date.parse('2026-12-08T17:00:00.000Z') + minute * 60_000 + second * 1000).toISOString();

const set = (overrides: Record<string, unknown>) => ({
  workout_exercise_id: 'we-squat',
  exercise_id: 'squat',
  name: 'Barbell Squat',
  equipment: 'barbell',
  primary_muscles: ['quadriceps', 'glutes'],
  superset_group: null,
  kind: 'normal',
  weight_kg: 100,
  reps: 5,
  duration_s: null,
  rpe: null,
  rir: null,
  completed_at: at(0),
  ...overrides,
});

const squat = [
  set({ kind: 'warmup', weight_kg: 60, reps: 8, completed_at: at(2) }),
  set({ completed_at: at(5) }),
  set({ completed_at: at(8), rpe: 8 }),
  set({ weight_kg: 105, reps: 3, completed_at: at(11, 30), rir: 1, kind: 'failure' }),
];
const curl = [
  set({
    workout_exercise_id: 'we-curl',
    exercise_id: 'custom-curl',
    name: null,
    equipment: 'dumbbell',
    primary_muscles: ['biceps'],
    weight_kg: 12,
    reps: 12,
    completed_at: at(40),
  }),
  // A break of over 15 minutes is not rest.
  set({
    workout_exercise_id: 'we-curl',
    exercise_id: 'custom-curl',
    name: null,
    equipment: 'dumbbell',
    primary_muscles: ['biceps'],
    weight_kg: 12,
    reps: 10,
    completed_at: at(58),
  }),
];

describe('workout block', () => {
  it('gives each exercise’s working sets, top weight, e1RM, rest, records and first time', async () => {
    const bests = [{ exercise_id: 'squat', max_weight: 102.5, est_1rm: 120, max_volume_set: 600, max_reps: 8 }];
    const blocks = await workoutBlocks(fakeTx([...squat, ...curl], bests, [], []), {
      workoutId: 'w1',
      workout: WORKOUT,
      locale: 'en',
    });
    const [s, c] = blocks.workout.exercises;
    expect(s).toEqual({
      name: 'Barbell Squat',
      equipment: 'barbell',
      primaryMuscles: ['quadriceps', 'glutes'],
      supersetGroup: null,
      warmupSets: 1,
      workingSets: 3,
      sets: [
        { kg: 100, reps: 5 },
        { kg: 100, reps: 5, rpe: 8 },
        { kg: 105, reps: 3, rir: 1, kind: 'failure' },
      ],
      volumeKg: 1315,
      topWeightKg: 105,
      bestE1rmKg: 116.7,
      medianRestS: 180,
      newRecords: ['max_weight'],
    });
    // A custom exercise has no name; never done before, so no records, only firstTime.
    expect(c).toMatchObject({ name: null, workingSets: 2, medianRestS: null, firstTime: true });
    expect(c).not.toHaveProperty('newRecords');
    expect(blocks.workout).toMatchObject({
      durationMin: 62,
      workingSets: 5,
      volumeKg: 1579,
      rpe: 8,
      load: 52.3,
      avgHeartRate: 118,
      energyKcal: 402,
      medianRestS: 180,
      muscles: {
        quadriceps: { sets: 3, volumeKg: 1315 },
        glutes: { sets: 3, volumeKg: 1315 },
        biceps: { sets: 2, volumeKg: 264 },
      },
    });
    expect(Object.keys(blocks.workout.muscles)).toEqual(['glutes', 'quadriceps', 'biceps']);
    expect(blocks).not.toHaveProperty('progression');
    expect(blocks).not.toHaveProperty('muscleBalance');
  });

  it('reads library names only, never a custom exercise’s or the workout’s free text', async () => {
    const tx = fakeTx([], [], [], []);
    await workoutBlocks(tx, { workoutId: 'w1', workout: WORKOUT, locale: 'de' });
    expect(tx.sql[0]).toContain('case when e.owner_user_id is null then');
    for (const statement of tx.sql) {
      expect(statement).not.toContain('notes');
      expect(statement).not.toContain('title');
    }
  });

  it('caps the listed sets per exercise but counts them all', async () => {
    const many = Array.from({ length: 15 }, (_, i) => set({ completed_at: at(i * 3) }));
    const blocks = await workoutBlocks(fakeTx(many, [], [], []), { workoutId: 'w1', workout: WORKOUT, locale: 'en' });
    expect(blocks.workout.exercises[0]!.sets).toHaveLength(WORKOUT_MAX_SETS);
    expect(blocks.workout.exercises[0]!.workingSets).toBe(15);
  });

  it('gives the progression by exercise index and the 14-day muscle balance', async () => {
    const previous = [
      { exercise_id: 'squat', days_ago: 3, sets: 3, top: 100, e1rm: 116.67, volume: 1500 },
      { exercise_id: 'squat', days_ago: 10, sets: 3, top: 97.5, e1rm: 113.75, volume: 1462.5 },
    ];
    const balance = [
      { muscle: 'quadriceps', sets: 9 },
      { muscle: 'chest', sets: 4 },
    ];
    const blocks = await workoutBlocks(fakeTx([...curl, ...squat], [], previous, balance), {
      workoutId: 'w1',
      workout: WORKOUT,
      locale: 'en',
    });
    expect(blocks.progression).toEqual([
      {
        exercise: 1,
        previous: [
          { daysAgo: 3, workingSets: 3, topWeightKg: 100, bestE1rmKg: 116.7, volumeKg: 1500 },
          { daysAgo: 10, workingSets: 3, topWeightKg: 97.5, bestE1rmKg: 113.8, volumeKg: 1463 },
        ],
      },
    ]);
    expect(blocks.muscleBalance).toEqual({ quadriceps: 9, chest: 4 });
  });
});

describe('recent-endurance block', () => {
  it('is left out without an activity', async () => {
    expect(await recentEndurance(fakeTx([]), { before: WORKOUT.started_at })).toBeUndefined();
  });

  it('gives each activity’s aggregates, rounded', async () => {
    const row = {
      hours_before: 20.6,
      sport: 'run',
      duration_s: 3605,
      distance_m: 10_420,
      avg_heart_rate: 151.4,
      load: 72.25,
    };
    expect(await recentEndurance(fakeTx([row]), { before: WORKOUT.started_at })).toEqual([
      { hoursBefore: 21, sport: 'run', durationMin: 60, distanceKm: 10.4, avgHeartRate: 151, load: 72.3 },
    ]);
  });
});
