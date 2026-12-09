import { describe, expect, it } from 'vitest';

import {
  brzyckiOneRepMax,
  computeStrengthRecords,
  detectNewStrengthRecords,
  epleyOneRepMax,
  estimateOneRepMax,
  previousExerciseSets,
  setVolumeKg,
  totalVolumeKg,
  type StrengthRecordSetInput,
  type StrengthSet,
} from '../src/index.js';

const done = '2026-12-01T10:00:00Z';

function set(
  weightKg: number | null,
  reps: number | null,
  extra: Partial<StrengthRecordSetInput> = {},
): StrengthRecordSetInput {
  return { setId: 's', kind: 'normal', weightKg, reps, completedAt: done, ...extra };
}

describe('estimateOneRepMax', () => {
  it('applies Epley by default and Brzycki on request', () => {
    expect(estimateOneRepMax(100, 10)).toBeCloseTo(133.33, 2);
    expect(epleyOneRepMax(100, 10)).toBeCloseTo(133.33, 2);
    expect(estimateOneRepMax(100, 10, 'brzycki')).toBeCloseTo(133.33, 2);
    expect(brzyckiOneRepMax(100, 5)).toBeCloseTo(112.5, 5);
    expect(estimateOneRepMax(100, 5)).toBeCloseTo(116.67, 2);
  });

  it('returns the lifted weight for a single rep', () => {
    expect(estimateOneRepMax(140, 1)).toBe(140);
    expect(estimateOneRepMax(140, 1, 'brzycki')).toBe(140);
  });

  it('returns null outside the valid range', () => {
    expect(estimateOneRepMax(100, 0)).toBeNull();
    expect(estimateOneRepMax(100, 13)).toBeNull();
    expect(estimateOneRepMax(100, 2.5)).toBeNull();
    expect(estimateOneRepMax(0, 5)).toBeNull();
    expect(estimateOneRepMax(-10, 5)).toBeNull();
    expect(estimateOneRepMax(Number.NaN, 5)).toBeNull();
  });

  it('applies the same limits to the formula helpers', () => {
    for (const helper of [epleyOneRepMax, brzyckiOneRepMax]) {
      expect(helper(100, 0)).toBeNull();
      expect(helper(100, 13)).toBeNull();
      expect(helper(100, 2.5)).toBeNull();
      expect(helper(0, 5)).toBeNull();
      expect(helper(Number.NaN, 5)).toBeNull();
    }
  });
});

describe('volume', () => {
  it('multiplies weight and reps, 0 when missing', () => {
    expect(setVolumeKg(set(60, 8))).toBe(480);
    expect(setVolumeKg(set(null, 8))).toBe(0);
    expect(setVolumeKg(set(60, null))).toBe(0);
  });

  it('sums working sets only', () => {
    const sets: StrengthSet[] = [
      set(40, 10, { kind: 'warmup' }),
      set(60, 8),
      set(60, 6, { kind: 'failure' }),
      set(40, 10, { kind: 'drop' }),
      set(60, 8, { completedAt: null }),
    ];
    expect(totalVolumeKg(sets)).toBe(480 + 360 + 400);
    expect(totalVolumeKg([])).toBe(0);
  });
});

describe('computeStrengthRecords', () => {
  it('finds the best set per kind and ignores warm-ups and uncompleted sets', () => {
    const records = computeStrengthRecords([
      set(200, 1, { setId: 'warm', kind: 'warmup' }),
      set(200, 1, { setId: 'open', completedAt: null }),
      set(100, 5, { setId: 'a' }),
      set(105, 2, { setId: 'b' }),
      set(60, 15, { setId: 'c' }),
    ]);
    expect(records.max_weight).toMatchObject({ value: 105, setId: 'b', achievedAt: done });
    expect(records.est_1rm?.setId).toBe('a');
    expect(records.est_1rm?.value).toBeCloseTo(116.67, 2);
    expect(records.max_volume_set).toMatchObject({ value: 900, setId: 'c' });
    expect(records.max_reps).toMatchObject({ value: 15, setId: 'c' });
  });

  it('keeps the earliest set on ties', () => {
    const records = computeStrengthRecords([
      set(100, 5, { setId: 'late', completedAt: '2026-12-02T10:00:00Z' }),
      set(100, 5, { setId: 'early', completedAt: '2026-11-01T10:00:00Z' }),
    ]);
    expect(records.max_weight?.setId).toBe('early');
  });

  it('breaks ties on the same time by set id, whatever the input order', () => {
    const at = '2026-12-02T10:00:00Z';
    const a = set(100, 5, { setId: 'a', completedAt: at });
    const b = set(100, 5, { setId: 'b', completedAt: at });
    expect(computeStrengthRecords([a, b]).max_weight?.setId).toBe('a');
    expect(computeStrengthRecords([b, a]).max_weight?.setId).toBe('a');
  });

  it('only tracks reps for bodyweight sets', () => {
    expect(computeStrengthRecords([set(null, 20)])).toEqual({
      max_reps: { kind: 'max_reps', value: 20, setId: 's', achievedAt: done },
    });
  });
});

describe('detectNewStrengthRecords', () => {
  it('reports only strictly improved or first records', () => {
    const previous = computeStrengthRecords([set(100, 5, { setId: 'old' })]);
    const found = detectNewStrengthRecords(previous, [set(100, 6, { setId: 'new' })]);
    expect(found.map((r) => r.kind)).toEqual(['est_1rm', 'max_volume_set', 'max_reps']);
    expect(detectNewStrengthRecords({}, [set(50, 5)]).length).toBe(4);
    expect(detectNewStrengthRecords(previous, [set(100, 5)])).toEqual([]);
  });
});

describe('previousExerciseSets', () => {
  const history = [
    { workoutId: 'w1', startedAt: '2026-11-20T09:00:00Z', sets: [set(50, 10, { setId: 'w1a' })] },
    {
      workoutId: 'w2',
      startedAt: '2026-11-27T09:00:00Z',
      sets: [
        set(30, 10, { setId: 'w2w', kind: 'warmup' }),
        set(55, 8, { setId: 'w2a' }),
        set(55, 8, { setId: 'w2b', completedAt: null }),
      ],
    },
    { workoutId: 'w3', startedAt: '2026-12-01T09:00:00Z', sets: [set(60, 5, { setId: 'w3a', completedAt: null })] },
  ];

  it('returns the completed sets of the latest workout with completed sets', () => {
    expect(previousExerciseSets(history).map((s) => s.setId)).toEqual(['w2w', 'w2a']);
  });

  it('skips the excluded workout and handles empty history', () => {
    expect(previousExerciseSets(history, 'w2').map((s) => s.setId)).toEqual(['w1a']);
    expect(previousExerciseSets([])).toEqual([]);
  });
});
