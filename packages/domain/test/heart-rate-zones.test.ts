import { expect, test } from 'vitest';

import { heartRateZone, timeInZones, zonesFromHeartRateReserve, zonesFromMaxHeartRate } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

test('builds zone boundaries from max heart rate and heart-rate reserve', () => {
  expect(zonesFromMaxHeartRate(200)).toEqual([120, 140, 160, 180]);
  expect(zonesFromHeartRateReserve(200, 50)).toEqual([140, 155, 170, 185]);
});

test('a boundary belongs to the zone above it', () => {
  const zones = [120, 140, 160, 180];
  expect([119, 120, 179.9, 185].map((bpm) => heartRateZone(zones, bpm))).toEqual([0, 1, 3, 4]);
});

test('holds samples, skips missing ones and drops recording gaps', () => {
  const stream = { time: [0, 10, 20, 100, 110], heartRate: [100, 150, null, 170, 170] };
  expect(timeInZones(stream, [120, 160])).toEqual([10, 0, 10]);
});

test('the run spends its recorded time in zones, without the auto-pause gap', () => {
  const { stream, truth } = fixtures.run;
  const zones = timeInZones(stream, zonesFromMaxHeartRate(190));
  expect(sum(zones)).toBe(truth.elapsedS - 91);
  // Steady running at about 152 bpm sits at 80 % of 190.
  expect(zones[3]! + zones[4]!).toBeGreaterThan(zones[0]! + zones[1]!);
});

test('sparse swim heart rate still covers the whole swim', () => {
  const { stream } = fixtures.swimPool;
  expect(sum(timeInZones(stream, zonesFromMaxHeartRate(190)))).toBe(707);
});

test('no heart rate, no time in zones', () => {
  expect(timeInZones({ time: [0, 60] }, [120, 160])).toEqual([0, 0, 0]);
});
