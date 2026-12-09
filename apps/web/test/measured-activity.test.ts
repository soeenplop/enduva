import type { MeasuredActiveEnergy } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { measuredActivityText } from '../src/nutrition/Targets';

// The line about a measured target's active energy (#496), in the default locale (en).
const active: MeasuredActiveEnergy = {
  windowDays: 3,
  daysWithData: 2,
  todayKcal: 400,
  averageKcal: 400,
  share: 0.5,
  creditedKcal: 200,
};

describe('measuredActivityText', () => {
  it('names today only for today, and the day otherwise', () => {
    expect(measuredActivityText(active, true)).toBe(
      'Active calories: 400 kcal today, 400 kcal per day over 3 days; 50 % counted: +200 kcal.',
    );
    expect(measuredActivityText(active, false)).toBe(
      'Active calories: 400 kcal on this day, 400 kcal per day over 3 days; 50 % counted: +200 kcal.',
    );
    const single = { ...active, windowDays: 1 };
    expect(measuredActivityText(single, true)).toBe('Active calories today: 400 kcal; 50 % counted: +200 kcal.');
    expect(measuredActivityText(single, false)).toBe('Active calories on this day: 400 kcal; 50 % counted: +200 kcal.');
  });

  it('says a day without data has none yet instead of showing 0 kcal', () => {
    const text = measuredActivityText({ ...active, todayKcal: null, daysWithData: 1 }, true);
    expect(text).toBe(
      'Active calories: none recorded for this day yet, 400 kcal per day over 3 days; 50 % counted: +200 kcal.',
    );
  });

  it('explains the fallback without any data', () => {
    const none = { ...active, todayKcal: null, averageKcal: null, daysWithData: 0, creditedKcal: 0 };
    expect(measuredActivityText(none, true)).toContain('basal metabolic rate × 1.2');
  });
});
