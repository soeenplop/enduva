import { expect, it } from 'vitest';
import { editWeight, kilograms } from '../src/nutrition/weight-draft';

it('keeps the original unit across a preference refresh until the draft is cleared', () => {
  const started = editWeight(null, '8', false);
  const refreshed = editWeight(started, '80', true);
  expect(refreshed?.imperial).toBe(false);
  expect(kilograms(refreshed)).toBe(80);
  const cleared = editWeight(refreshed, '', true);
  expect(cleared).toBeNull();
  const pounds = editWeight(cleared, '180', true);
  expect(kilograms(editWeight(pounds, '180.5', false))).toBeCloseTo(81.873, 2);
});
