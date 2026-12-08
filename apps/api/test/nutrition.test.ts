// Nutrition targets (task 3.5): the age on a day, from the profile's birth date.
import { expect, it } from 'vitest';

import { ageOn } from '../src/nutrition/nutrition.controller.js';

it('counts full years up to the day', () => {
  expect(ageOn('1990-06-15', '2026-06-14')).toBe(35);
  expect(ageOn('1990-06-15', '2026-06-15')).toBe(36);
  expect(ageOn('1990-06-15', '2026-12-05')).toBe(36);
  expect(ageOn('2000-02-29', '2026-02-28')).toBe(25);
  expect(ageOn('2000-02-29', '2026-03-01')).toBe(26);
});
