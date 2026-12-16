import { describe, expect, it } from 'vitest';

import { WeeklySummaryQuery } from '../src/index.js';

describe('WeeklySummaryQuery', () => {
  it('accepts weeks from 2000 to 2100 and none', () => {
    for (const week of ['2000-01-01', '2026-12-16', '2100-12-31']) {
      expect(WeeklySummaryQuery.safeParse({ week }).success).toBe(true);
    }
    expect(WeeklySummaryQuery.safeParse({}).success).toBe(true);
  });

  it('rejects weeks outside the bounds', () => {
    for (const week of ['1999-12-31', '2101-01-01', '9999-12-31']) {
      expect(WeeklySummaryQuery.safeParse({ week }).success).toBe(false);
    }
  });
});
