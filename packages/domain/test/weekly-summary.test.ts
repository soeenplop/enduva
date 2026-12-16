import { describe, expect, it } from 'vitest';

import {
  addDays,
  type SummaryNutritionDay,
  weeklySummary,
  type WeeklySummaryInput,
  weekStartOf,
} from '../src/index.js';

// Fixture week (task 4.7 acceptance): a hybrid athlete's week with a plan of 5 sessions (4 done, 1 skipped), three
// runs, a ride and two strength workouts, and five logged days of food against a 2400 kcal / 150 g protein target.
const TARGET = { kcal: 2400, proteinG: 150, carbsG: 280, fatG: 75 };
const day = (date: string, kcal: number, proteinG: number): SummaryNutritionDay => ({
  date,
  intake: { kcal, proteinG, carbsG: 250, fatG: 80 },
  target: TARGET,
});
const FIXTURE_WEEK: WeeklySummaryInput = {
  sessions: [
    { kind: 'endurance', status: 'done' },
    { kind: 'strength', status: 'done' },
    { kind: 'endurance', status: 'done' },
    { kind: 'strength', status: 'done' },
    { kind: 'endurance', status: 'skipped' },
  ],
  activities: [
    { sport: 'run', durationS: 2700, distanceM: 8000, load: 45, rpe: 5 },
    { sport: 'run', durationS: 3600, distanceM: 10_500, load: 70, rpe: 7 },
    { sport: 'ride', durationS: 5400, distanceM: 45_000, load: 80, rpe: 6 },
    { sport: 'run', durationS: 1800, distanceM: 5000, load: null, rpe: null },
  ],
  workouts: [
    { durationS: 3300, workingSets: 18, volumeKg: 9200.4, load: 40, rpe: 8 },
    { durationS: 3000, workingSets: 15, volumeKg: 7400, load: 35, rpe: null },
  ],
  nutrition: [
    day('2026-12-07', 2350, 140),
    day('2026-12-08', 2500, 155),
    day('2026-12-09', 2300, 120),
    day('2026-12-10', 2450, 150),
    day('2026-12-12', 2600, 160),
  ],
  load: { ctlStart: 48.2, ctlEnd: 51.66, tsbEnd: -6.04 },
};

describe('weeklySummary', () => {
  it('summarises the fixture week', () => {
    expect(weeklySummary(FIXTURE_WEEK)).toEqual({
      training: {
        plan: { planned: 5, done: 4, skipped: 1, open: 0, completionPercent: 80 },
        sessions: 6,
        durationS: 19_800,
        distanceM: 68_500,
        load: 270,
        unscoredSessions: 1,
        averageRpe: 6.5,
        rpeRatings: 4,
        sports: [
          { sport: 'run', sessions: 3, durationS: 8100, distanceM: 23_500 },
          { sport: 'ride', sessions: 1, durationS: 5400, distanceM: 45_000 },
        ],
        strength: { workouts: 2, durationS: 6300, workingSets: 33, volumeKg: 16_600 },
        fitness: { ctl: 51.7, ctlChange: 3.5, tsb: -6 },
      },
      nutrition: {
        daysLogged: 5,
        averageIntake: { kcal: 2440, proteinG: 145, carbsG: 250, fatG: 80 },
        averageTarget: TARGET,
        daysWithTarget: 5,
        daysOnTarget: 5,
      },
      highlights: ['kcal_on_target'],
    });
  });

  it('reports a complete plan week', () => {
    const sessions = FIXTURE_WEEK.sessions.map((s) => ({ ...s, status: 'done' as const }));
    expect(weeklySummary({ ...FIXTURE_WEEK, sessions }).highlights).toEqual(['plan_complete', 'kcal_on_target']);
  });

  it('reports a missed week without training or food', () => {
    const sessions = FIXTURE_WEEK.sessions.map((s) => ({ ...s, status: 'planned' as const }));
    const summary = weeklySummary({ sessions, activities: [], workouts: [], nutrition: [] });
    expect(summary.training.plan).toEqual({ planned: 5, done: 0, skipped: 0, open: 5, completionPercent: 0 });
    expect(summary.training.load).toBeNull();
    expect(summary.training.averageRpe).toBeNull();
    expect(summary.training.fitness).toBeNull();
    expect(summary.nutrition).toEqual({
      daysLogged: 0,
      averageIntake: null,
      averageTarget: null,
      daysWithTarget: 0,
      daysOnTarget: 0,
    });
    expect(summary.highlights).toEqual(['plan_missed', 'no_training', 'no_nutrition']);
  });

  it('has no plan block without planned sessions', () => {
    expect(weeklySummary({ ...FIXTURE_WEEK, sessions: [] }).training.plan).toBeNull();
  });

  it('flags a hard week by RPE', () => {
    const activities = FIXTURE_WEEK.activities.map((a) => ({ ...a, rpe: 9 }));
    expect(weeklySummary({ ...FIXTURE_WEEK, activities }).highlights).toContain('high_rpe');
  });

  it('flags too much, too little and low protein', () => {
    const over = FIXTURE_WEEK.nutrition.map((d) => ({ ...d, intake: { ...d.intake, kcal: 2900 } }));
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: over }).highlights).toEqual(['kcal_above_target']);
    const under = FIXTURE_WEEK.nutrition.map((d) => ({ ...d, intake: { ...d.intake, kcal: 1800, proteinG: 100 } }));
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: under }).highlights).toEqual([
      'kcal_below_target',
      'protein_low',
    ]);
  });

  it('marks a partly logged week and compares only days with a target', () => {
    const nutrition = [
      day('2026-12-07', 2400, 150),
      { date: '2026-12-08', intake: { kcal: 5000, proteinG: 10, carbsG: 0, fatG: 0 }, target: null },
    ];
    const summary = weeklySummary({ ...FIXTURE_WEEK, nutrition });
    expect(summary.nutrition.daysLogged).toBe(2);
    expect(summary.nutrition.daysWithTarget).toBe(1);
    expect(summary.highlights).toEqual(['few_days_logged']);
  });

  it('judges no intake against the target with fewer than four logged days', () => {
    const over = FIXTURE_WEEK.nutrition.slice(0, 3).map((d) => ({ ...d, intake: { ...d.intake, kcal: 4000 } }));
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: over }).highlights).toEqual(['few_days_logged']);
    const under = FIXTURE_WEEK.nutrition.slice(0, 3).map((d) => ({ ...d, intake: { ...d.intake, kcal: 1000 } }));
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: under }).highlights).toEqual(['few_days_logged']);
  });

  it('counts exactly ±10 % of the energy target as on target', () => {
    const at = (kcal: number) =>
      FIXTURE_WEEK.nutrition.map((d) => ({
        ...d,
        intake: { ...d.intake, kcal },
        target: { ...TARGET, kcal: 2000 },
      }));
    for (const kcal of [2200, 1800]) {
      const summary = weeklySummary({ ...FIXTURE_WEEK, nutrition: at(kcal) });
      expect(summary.nutrition.daysOnTarget).toBe(5);
      expect(summary.highlights).toEqual(['kcal_on_target']);
    }
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: at(2201) }).highlights).toEqual(['kcal_above_target']);
    expect(weeklySummary({ ...FIXTURE_WEEK, nutrition: at(1799) }).highlights).toEqual(['kcal_below_target']);
  });

  it('judges RPE by the unrounded mean', () => {
    // 7.95 rounds to 8.0 for display but is below the threshold of 8.
    const ratings = [8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 7];
    const activities = ratings.map((rpe) => ({ sport: 'run', durationS: 600, distanceM: 2000, load: 10, rpe }));
    const summary = weeklySummary({ ...FIXTURE_WEEK, activities, workouts: [] });
    expect(summary.training.averageRpe).toBe(8);
    expect(summary.highlights).not.toContain('high_rpe');
  });
});

describe('weekStartOf', () => {
  it('finds the week start for a Monday or Sunday week', () => {
    // 2026-12-10 is a Thursday.
    expect(weekStartOf('2026-12-10', 1)).toBe('2026-12-07');
    expect(weekStartOf('2026-12-07', 1)).toBe('2026-12-07');
    expect(weekStartOf('2026-12-13', 1)).toBe('2026-12-07');
    expect(weekStartOf('2026-12-10', 7)).toBe('2026-12-06');
    expect(weekStartOf('2026-12-06', 7)).toBe('2026-12-06');
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
  });
});
