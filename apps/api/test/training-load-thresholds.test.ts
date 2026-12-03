// Thresholds on a given day (task 1.12b, ADR-0006): user overrides with validity dates win over estimates, which win
// over the age-based fallback; everything not set by the user is an estimate.
import { tanakaHrMax } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import { ageOn, resolveThresholds, type ThresholdRow, thresholdsVersion } from '../src/training-load/thresholds.js';

const rows: ThresholdRow[] = [
  { source: 'user', validFrom: '2026-01-01', lthr: 160, hrRest: 50 },
  { source: 'user', validFrom: '2026-06-01', lthr: 170, hrRest: null },
  { source: 'auto', validFrom: '2026-01-01', hrMax: 190, lthr: 150, thresholdSpeedMps: 3.5 },
  { source: 'auto', validFrom: '2026-09-01', thresholdSpeedMps: 3.8 },
];

describe('resolveThresholds', () => {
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
    const fallback = resolveThresholds([], '2026-05-01', '1990-05-02');
    expect(fallback.hrMax).toBeCloseTo(tanakaHrMax(35));
    expect(fallback.lthr).toBeCloseTo(0.89 * tanakaHrMax(35));
    expect(fallback.estimated).toEqual(['hrMax', 'lthr']);
    const own = resolveThresholds(
      [{ source: 'user', validFrom: '2026-01-01', hrMax: 200 }],
      '2026-05-01',
      '1990-05-02',
    );
    expect(own).toEqual({ hrMax: 200, lthr: 178, estimated: ['lthr'] });
  });
});

describe('ageOn', () => {
  it('counts full years', () => {
    expect(ageOn('1990-05-02', '2026-05-01')).toBe(35);
    expect(ageOn('1990-05-02', '2026-05-02')).toBe(36);
  });
});

describe('thresholdsVersion', () => {
  it('changes with a value or its estimate flag, not with key order', () => {
    const base = thresholdsVersion({ lthr: 160, hrMax: 190, estimated: ['hrMax'] });
    expect(thresholdsVersion({ hrMax: 190, lthr: 160, estimated: ['hrMax'] })).toBe(base);
    expect(thresholdsVersion({ hrMax: 190, lthr: 161, estimated: ['hrMax'] })).not.toBe(base);
    expect(thresholdsVersion({ hrMax: 190, lthr: 160 })).not.toBe(base);
  });
});
