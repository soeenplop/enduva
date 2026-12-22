import { expect, test } from 'vitest';

import {
  heartRateZone,
  heartRateZoneDistribution,
  isValidHeartRateZoneBoundaries,
  timeInZones,
  zonesFromHeartRateReserve,
  zonesFromMaxHeartRate,
} from '../src/index.js';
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

test('heartRateZoneDistribution uses HRR when both hrMax and hrRest are provided', () => {
  const stream = {
    time: [0, 10, 20, 30, 40, 50],
    heartRate: [130, 145, 160, 175, 190, 190],
  };
  const dist = heartRateZoneDistribution(stream, {
    hrMax: 200,
    hrRest: 50,
    isHrMaxEstimated: false,
    isHrRestEstimated: false,
  });
  expect(dist).not.toBeNull();
  expect(dist!.basis).toBe('hr_reserve');
  expect(dist!.isEstimate).toBe(false);
  expect(dist!.hrMax).toBe(200);
  expect(dist!.hrRest).toBe(50);
  expect(dist!.totalSeconds).toBe(50);
  expect(dist!.zones).toEqual([
    { zone: 1, minBpm: null, maxBpm: 140, seconds: 10, share: 0.2 },
    { zone: 2, minBpm: 140, maxBpm: 155, seconds: 10, share: 0.2 },
    { zone: 3, minBpm: 155, maxBpm: 170, seconds: 10, share: 0.2 },
    { zone: 4, minBpm: 170, maxBpm: 185, seconds: 10, share: 0.2 },
    { zone: 5, minBpm: 185, maxBpm: null, seconds: 10, share: 0.2 },
  ]);
});

test('heartRateZoneDistribution uses max_hr when hrRest is absent and preserves estimate flag', () => {
  const stream = {
    time: [0, 10, 20],
    heartRate: [110, 165, 165],
  };
  const dist = heartRateZoneDistribution(stream, {
    hrMax: 200,
    isHrMaxEstimated: true,
  });
  expect(dist).not.toBeNull();
  expect(dist!.basis).toBe('max_hr');
  expect(dist!.isEstimate).toBe(true);
  expect(dist!.hrRest).toBeNull();
  expect(dist!.zones.map((z) => z.seconds)).toEqual([10, 0, 0, 10, 0]);
  expect(dist!.zones.map((z) => z.minBpm)).toEqual([null, 120, 140, 160, 180]);
  expect(dist!.zones.map((z) => z.maxBpm)).toEqual([120, 140, 160, 180, null]);
});

test('heartRateZoneDistribution falls back to observed_max_hr when no threshold is configured', () => {
  const time = Array.from({ length: 21 }, (_, i) => i);
  const heartRate = time.map((t) => (t < 10 ? 130 : 180));
  const dist = heartRateZoneDistribution({ time, heartRate });
  expect(dist).not.toBeNull();
  expect(dist!.basis).toBe('observed_max_hr');
  expect(dist!.isEstimate).toBe(true);
  expect(dist!.hrMax).toBe(180);
  expect(dist!.hrRest).toBeNull();
  expect(dist!.totalSeconds).toBe(20);
  // 130 / 180 = 0.722 -> Z3 (10 s), 180 / 180 = 1.0 -> Z5 (10 s).
  expect(dist!.zones.map((z) => z.seconds)).toEqual([0, 0, 10, 0, 10]);
});

test('heartRateZoneDistribution returns null without valid HR data or zoned duration', () => {
  expect(heartRateZoneDistribution({ time: [0, 10] })).toBeNull();
  expect(heartRateZoneDistribution({ time: [0], heartRate: [150] })).toBeNull();
  // Implausible HR samples with no threshold configured -> null.
  expect(heartRateZoneDistribution({ time: [0, 10, 20], heartRate: [50, 55, 55] })).toBeNull();
  // Recording gap exceeds maxGapS -> zero zoned seconds -> null.
  expect(heartRateZoneDistribution({ time: [0, 100], heartRate: [150, 155] }, { hrMax: 190 })).toBeNull();
});

test('excludes invalid HR samples (0, negative, <30, >250, NaN) while admitting legitimate easy-effort HR', () => {
  // Exact scenario from review: [0, 300, 150] over [0, 10, 20] leaves only one valid point (150 at t=20), so 0 s total.
  const onlyTrailingValid = { time: [0, 10, 20], heartRate: [0, 300, 150] };
  expect(timeInZones(onlyTrailingValid, zonesFromMaxHeartRate(200))).toEqual([0, 0, 0, 0, 0]);
  expect(heartRateZoneDistribution(onlyTrailingValid, { hrMax: 200 })).toBeNull();

  // Mixed null, invalid (0, -5, 20, 300, NaN), valid easy-effort (55, 85 -> Z1) and hard-effort (180 -> Z4) with HRR.
  const mixed = {
    time: [0, 5, 10, 15, 20, 25, 30, 35, 40, 50],
    heartRate: [0, 55, -5, 20, 85, 300, Number.NaN, null, 180, 180],
  };
  const dist = heartRateZoneDistribution(mixed, { hrMax: 200, hrRest: 50 });
  expect(dist).not.toBeNull();
  expect(dist!.basis).toBe('hr_reserve');
  // Valid points: (5, 55), (20, 85), (40, 180), (50, 180).
  // Spans: 5..20 (15 s @ 55 -> Z1), 20..40 (20 s @ 85 -> Z1), 40..50 (10 s @ 180 -> Z4 [170, 185)).
  expect(dist!.totalSeconds).toBe(45);
  expect(dist!.zones.map((z) => z.seconds)).toEqual([35, 0, 0, 10, 0]);
});

test('heartRateZoneDistribution uses custom user-set zone boundaries over percentage derivation', () => {
  expect(isValidHeartRateZoneBoundaries([125, 145, 162, 178])).toBe(true);
  expect(isValidHeartRateZoneBoundaries([125, 145, 145, 178])).toBe(false);
  expect(isValidHeartRateZoneBoundaries([125, 145, 162])).toBe(false);
  expect(isValidHeartRateZoneBoundaries([20, 145, 162, 178])).toBe(false);

  const stream = {
    time: [0, 10, 20, 30, 40, 50],
    heartRate: [120, 130, 150, 170, 180, 180],
  };
  const dist = heartRateZoneDistribution(stream, {
    hrMax: 195,
    hrRest: 52,
    isHrMaxEstimated: true,
    isHrRestEstimated: true,
    boundaries: [125, 145, 162, 178],
  });
  expect(dist).not.toBeNull();
  expect(dist!.basis).toBe('custom');
  expect(dist!.isEstimate).toBe(false);
  expect(dist!.zones).toEqual([
    { zone: 1, minBpm: null, maxBpm: 125, seconds: 10, share: 0.2 },
    { zone: 2, minBpm: 125, maxBpm: 145, seconds: 10, share: 0.2 },
    { zone: 3, minBpm: 145, maxBpm: 162, seconds: 10, share: 0.2 },
    { zone: 4, minBpm: 162, maxBpm: 178, seconds: 10, share: 0.2 },
    { zone: 5, minBpm: 178, maxBpm: null, seconds: 10, share: 0.2 },
  ]);
});
