import { describe, expect, it } from 'vitest';

import { exerciseProgress, type StrengthRecordSetInput } from '../src/index.js';

function set(setId: string, weightKg: number | null, reps: number | null, extra: Partial<StrengthRecordSetInput> = {}) {
  return { setId, kind: 'normal', weightKg, reps, completedAt: '2026-11-01T10:00:00Z', ...extra } as const;
}

describe('exerciseProgress', () => {
  it('gives per-workout bests oldest first and the all-time records with their workout', () => {
    const progress = exerciseProgress([
      {
        workoutId: 'w2',
        startedAt: '2026-11-08T09:00:00Z',
        sets: [
          set('b1', 100, 5, { completedAt: '2026-11-08T09:10:00Z' }),
          set('b2', 90, 8, { completedAt: '2026-11-08T09:15:00Z' }),
        ],
      },
      {
        workoutId: 'w1',
        startedAt: '2026-11-01T09:00:00Z',
        sets: [set('a0', 40, 10, { kind: 'warmup' }), set('a1', 95, 5), set('a2', 60, 15)],
      },
    ]);
    expect(progress.sessions).toEqual([
      {
        workoutId: 'w1',
        startedAt: '2026-11-01T09:00:00Z',
        estOneRepMaxKg: 95 * (1 + 5 / 30),
        maxWeightKg: 95,
        volumeKg: 1375,
        maxReps: 15,
      },
      {
        workoutId: 'w2',
        startedAt: '2026-11-08T09:00:00Z',
        estOneRepMaxKg: 100 * (1 + 5 / 30),
        maxWeightKg: 100,
        volumeKg: 1220,
        maxReps: 8,
      },
    ]);
    expect(progress.records.map((r) => [r.kind, r.value, r.workoutId, r.setId])).toEqual([
      ['max_weight', 100, 'w2', 'b1'],
      ['est_1rm', 100 * (1 + 5 / 30), 'w2', 'b1'],
      ['max_volume_set', 900, 'w1', 'a2'],
      ['max_reps', 15, 'w1', 'a2'],
    ]);
  });

  it('keeps bodyweight sessions for reps and leaves out workouts without a completed working set', () => {
    const progress = exerciseProgress([
      { workoutId: 'bw', startedAt: '2026-11-01T09:00:00Z', sets: [set('p1', null, 12)] },
      { workoutId: 'open', startedAt: '2026-11-02T09:00:00Z', sets: [set('p2', 80, 5, { completedAt: null })] },
      { workoutId: 'warm', startedAt: '2026-11-03T09:00:00Z', sets: [set('p3', 40, 10, { kind: 'warmup' })] },
    ]);
    expect(progress.sessions).toEqual([
      {
        workoutId: 'bw',
        startedAt: '2026-11-01T09:00:00Z',
        estOneRepMaxKg: null,
        maxWeightKg: null,
        volumeKg: 0,
        maxReps: 12,
      },
    ]);
    expect(progress.records.map((r) => r.kind)).toEqual(['max_reps']);
  });

  it('is empty without history', () => {
    expect(exerciseProgress([])).toEqual({ sessions: [], records: [] });
  });
});
