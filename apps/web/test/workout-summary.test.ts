import { describe, expect, it } from 'vitest';
import { formatKg, formatWorkoutStart, summarizeExercise, workoutVolumeKg } from '../src/strength/workout-summary';

const done = '2026-12-01T10:00:00Z';
const set = (
  kind: 'normal' | 'warmup',
  weightKg: number | null,
  reps: number | null,
  completedAt: string | null = done,
) => ({
  id: '00000000-0000-4000-8000-000000000001',
  version: 1,
  sortOrder: 0,
  kind,
  weightKg,
  reps,
  durationS: null,
  distanceM: null,
  rpe: null,
  rir: null,
  completedAt,
});

describe('workout summary', () => {
  it('counts completed working sets only and takes the best 1RM estimate', () => {
    const sets = [set('warmup', 40, 10), set('normal', 100, 5), set('normal', 90, 8), set('normal', 120, 3, null)];
    expect(summarizeExercise({ sets })).toEqual({
      volumeKg: 500 + 720,
      bestOneRepMaxKg: 100 * (1 + 5 / 30),
      workingSets: 2,
    });
    expect(summarizeExercise({ sets: [set('normal', null, 10)] })).toEqual({
      volumeKg: 0,
      bestOneRepMaxKg: null,
      workingSets: 1,
    });
    expect(workoutVolumeKg([{ sets }, { sets: [set('normal', 10, 10)] }])).toBe(1320);
  });

  it('formats kilograms for the locale', () => {
    expect(formatKg(1320, 'de')).toBe('1.320 kg');
    expect(formatKg(42.25, 'en')).toBe('42.3 kg');
  });

  it('formats the start in an unknown time zone as UTC', () => {
    const start = '2026-12-01T10:00:00Z';
    expect(formatWorkoutStart(start, 'en', 'Mars/Olympus_Mons')).toBe(formatWorkoutStart(start, 'en', 'UTC'));
    expect(formatWorkoutStart(start, 'en', 'Europe/Berlin')).toContain('11:00');
  });
});
