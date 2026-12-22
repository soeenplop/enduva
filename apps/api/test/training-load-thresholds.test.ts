// Thresholds on a given day (task 1.12b, ADR-0006): user overrides with validity dates win over estimates, which win
// over the age-based fallback; everything not set by the user is an estimate.
import { tanakaHrMax } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import {
  ageOn,
  LOAD_RULES_VERSION,
  resolveThresholds,
  type ThresholdRow,
  thresholdsVersion,
} from '../src/training-load/thresholds.js';

const rows: ThresholdRow[] = [
  { source: 'user', validFrom: '2026-01-01', lthr: 160, hrRest: 50 },
  { source: 'user', validFrom: '2026-06-01', lthr: 170, hrRest: null },
  { source: 'auto', validFrom: '2026-01-01', hrMax: 190, lthr: 150, thresholdSpeedMps: 3.5 },
  { source: 'auto', validFrom: '2026-09-01', thresholdSpeedMps: 3.8 },
];

it('uses an observed peak only on request, with manual priority and a Nes fallback', () => {
  const date = '2026-03-01';
  const birth = '1990-03-02';
  expect(resolveThresholds([], date, birth, 'observed', 197).hrMax).toBe(197);
  expect(resolveThresholds([], date, birth, 'observed').hrMax).toBeCloseTo(211 - 0.64 * 35);
  expect(resolveThresholds([], date, birth, 'nes', 197).hrMax).toBeCloseTo(211 - 0.64 * 35);
  expect(resolveThresholds([{ source: 'user', validFrom: date, hrMax: 191 }], date, birth, 'observed', 197).hrMax).toBe(
    191,
  );
});

describe('resolveThresholds', () => {
  it('prioritizes manual zones over dated Apple readings without changing scalar thresholds', () => {
    const apple = [105, 125, 145, 165],
      manual = [110, 130, 150, 170];
    const history: ThresholdRow[] = [
      ...rows,
      { source: 'apple_health', validFrom: '2026-03-01', hrZoneBoundaries: apple, hrMax: 222 },
      { source: 'user', validFrom: '2026-04-01', hrZoneBoundaries: manual },
      { source: 'apple_health', validFrom: '2026-05-01', hrZoneBoundaries: apple },
    ];
    expect(resolveThresholds(history, '2026-02-01').hrZoneBoundaries).toBeUndefined();
    expect(resolveThresholds(history, '2026-03-01')).toMatchObject({ hrZoneBoundaries: apple, hrMax: 190 });
    expect(resolveThresholds(history, '2026-06-01').hrZoneBoundaries).toEqual(manual);
  });
  it('takes each value from the latest user row valid on the day, then the latest estimate', () => {
    expect(resolveThresholds(rows, '2026-03-15')).toEqual({
      hrMax: 190,
      hrRest: 50,
      lthr: 160,
      thresholdSpeedMps: 3.5,
      estimated: ['hrMax', 'thresholdSpeedMps'],
    });
    // The June override changes LTHR only; the earlier resting HR stays, and the September estimate applies.
    expect(resolveThresholds(rows, '2026-10-01')).toMatchObject({ lthr: 170, hrRest: 50, thresholdSpeedMps: 3.8 });
  });

  it('ignores rows that start after the day', () => {
    expect(resolveThresholds(rows, '2025-12-31')).toEqual({});
  });

  it('falls back to the age-based estimate, below the user’s values', () => {
    const fallback = resolveThresholds([], '2026-05-01', '1990-05-02', 'tanaka');
    expect(fallback.hrMax).toBeCloseTo(tanakaHrMax(35));
    expect(fallback.lthr).toBeCloseTo(0.89 * tanakaHrMax(35));
    expect(fallback.estimated).toEqual(['hrMax', 'lthr']);
    const own = resolveThresholds(
      [{ source: 'user', validFrom: '2026-01-01', hrMax: 200, hrZoneBoundaries: [125, 145, 162, 178] }],
      '2026-05-01',
      '1990-05-02',
    );
    expect(own).toEqual({
      hrMax: 200,
      lthr: 178,
      hrZoneBoundaries: [125, 145, 162, 178],
      estimated: ['lthr'],
    });
  });
});

describe('ageOn', () => {
  it('counts full years', () => {
    expect(ageOn('1990-05-02', '2026-05-01')).toBe(35);
    expect(ageOn('1990-05-02', '2026-05-02')).toBe(36);
  });
});

describe('thresholdsVersion', () => {
  const tss = { model: 'tss', sex: null } as const;
  it('changes with a value or its estimate flag, not with key order', () => {
    const base = thresholdsVersion({ lthr: 160, hrMax: 190, estimated: ['hrMax'] }, tss);
    expect(thresholdsVersion({ hrMax: 190, lthr: 160, estimated: ['hrMax'] }, tss)).toBe(base);
    expect(thresholdsVersion({ hrMax: 190, lthr: 161, estimated: ['hrMax'] }, tss)).not.toBe(base);
    expect(thresholdsVersion({ hrMax: 190, lthr: 160 }, tss)).not.toBe(base);
  });

  it('changes with the load model and, under TRIMP^exp only, with the sex (#699)', () => {
    const values = { lthr: 160, hrMax: 190 };
    const trimp = thresholdsVersion(values, { model: 'trimp', sex: 'male' });
    expect(thresholdsVersion(values, tss)).not.toBe(trimp);
    expect(thresholdsVersion(values, { model: 'trimp', sex: 'female' })).not.toBe(trimp);
    expect(thresholdsVersion(values, { model: 'tss', sex: 'female' })).toBe(thresholdsVersion(values, tss));
    // Rows from before the rules version are bare arrays, so they never match.
    expect(trimp).toContain(`"rules":${LOAD_RULES_VERSION}`);
  });
});
