import { describe, expect, it } from 'vitest';

import { progressionIncrementKg, type StrengthSet, suggestProgression } from '../src/index.js';

const done = '2026-11-01T10:00:00Z';
const set = (weightKg: number | null, reps: number | null, extra: Partial<StrengthSet> = {}): StrengthSet => ({
  kind: 'normal',
  weightKg,
  reps,
  completedAt: done,
  ...extra,
});
const range = { reps: 8, repsMax: 12 };

describe('suggestProgression', () => {
  it('has nothing to suggest without completed working sets', () => {
    const sets = [set(40, 10, { kind: 'warmup' }), set(60, 10, { completedAt: null }), set(60, null)];
    expect(suggestProgression(sets, range, 2.5)).toEqual({ action: 'no_history', weightKg: null, reps: null });
  });

  it('adds weight once every set at the working weight reaches the top of the range', () => {
    const sets = [set(40, 5, { kind: 'warmup' }), set(60, 12), set(60, 12), set(50, 6)];
    expect(suggestProgression(sets, range, 2.5)).toEqual({ action: 'increase_weight', weightKg: 62.5, reps: 8 });
  });

  it('adds a rep within the range, from the weakest set', () => {
    expect(suggestProgression([set(60, 11), set(60, 9)], range, 2.5)).toEqual({
      action: 'add_reps',
      weightKg: 60,
      reps: 10,
    });
  });

  it('holds the weight below the range', () => {
    expect(suggestProgression([set(60, 8), set(60, 6)], range, 2.5)).toEqual({ action: 'hold', weightKg: 60, reps: 8 });
  });

  it('treats a fixed target as a range of one', () => {
    expect(suggestProgression([set(100, 5), set(100, 5)], { reps: 5, repsMax: null }, 2.5)).toEqual({
      action: 'increase_weight',
      weightKg: 102.5,
      reps: 5,
    });
  });

  it('progresses bodyweight and zero-increment exercises by reps only', () => {
    expect(suggestProgression([set(null, 12), set(0, 13)], range, 2.5)).toEqual({
      action: 'add_reps',
      weightKg: null,
      reps: 13,
    });
    expect(suggestProgression([set(10, 12)], range, progressionIncrementKg('bands'))).toEqual({
      action: 'add_reps',
      weightKg: 10,
      reps: 13,
    });
  });

  it('progresses assisted exercises from the least assistance by taking an increment off', () => {
    const assisted = { assisted: true };
    expect(suggestProgression([set(30, 12), set(20, 12)], range, 2.5, assisted)).toEqual({
      action: 'increase_weight',
      weightKg: 17.5,
      reps: 8,
    });
    expect(suggestProgression([set(30, 12), set(20, 10)], range, 2.5, assisted)).toEqual({
      action: 'add_reps',
      weightKg: 20,
      reps: 11,
    });
    expect(suggestProgression([set(2, 12)], range, 2.5, assisted).weightKg).toBe(0);
    // Explicit 0 kg is the least assistance: reps only from there.
    expect(suggestProgression([set(20, 12), set(0, 9)], range, 2.5, assisted)).toEqual({
      action: 'add_reps',
      weightKg: null,
      reps: 10,
    });
  });

  it('uses the usual weight step of the equipment', () => {
    expect([
      progressionIncrementKg('barbell'),
      progressionIncrementKg('dumbbell'),
      progressionIncrementKg('kettlebell'),
    ]).toEqual([2.5, 2, 4]);
    expect(suggestProgression([set(22.5, 12)], range, progressionIncrementKg('dumbbell')).weightKg).toBe(24.5);
  });
});
