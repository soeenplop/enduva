import { expect, test } from 'vitest';

import {
  HUNDRED_METRES_M,
  KILOMETRE_M,
  MILE_M,
  paceSecondsPer,
  paceToSpeed,
  speedMps,
  speedToPace,
} from '../src/index.js';

test('speed and pace from distance and time', () => {
  expect(speedMps(10_000, 3000)).toBeCloseTo(3.333, 3);
  expect(paceSecondsPer(KILOMETRE_M, 10_000, 3000)).toBe(300);
  expect(paceSecondsPer(MILE_M, 10_000, 3000)).toBeCloseTo(482.8, 1);
  expect(paceSecondsPer(HUNDRED_METRES_M, 1500, 1800)).toBe(120);
});

test('converts between speed and pace', () => {
  expect(speedToPace(4, KILOMETRE_M)).toBe(250);
  expect(paceToSpeed(250, KILOMETRE_M)).toBe(4);
});

test('returns null instead of dividing by zero', () => {
  expect(speedMps(100, 0)).toBeNull();
  expect(paceSecondsPer(KILOMETRE_M, 0, 60)).toBeNull();
  expect(speedToPace(0, KILOMETRE_M)).toBeNull();
  expect(paceToSpeed(0, KILOMETRE_M)).toBeNull();
});
