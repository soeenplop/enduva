import { describe, expect, it } from 'vitest';

import {
  ALL_STANDARD_EFFORT_DISTANCES_M,
  bestEffortForDistance,
  bestEffortsForDistances,
  bestEffortsFromStream,
  computePersonalRecords,
  type ActivityRecordInput,
  type ActivityStream,
} from '../src/index.js';

/** Builds a 1 Hz stream with piecewise-constant speed segments `[durationS, speedMps]`. */
function piecewiseStream(segments: readonly (readonly [number, number])[]): ActivityStream {
  const time: number[] = [0];
  const distance: number[] = [0];
  let t = 0;
  let d = 0;
  for (const [durationS, speedMps] of segments) {
    for (let s = 0; s < durationS; s++) {
      t += 1;
      d += speedMps;
      time.push(t);
      distance.push(d);
    }
  }
  return { time, distance };
}

describe('bestEffortForDistance', () => {
  it('finds the fastest sliding window embedded inside a slower run', () => {
    // 1000 m warm-up at 2.5 m/s (400 s), then 1000 m surge at 5.0 m/s (200 s), then 1000 m cool-down at 2.5 m/s.
    const stream = piecewiseStream([
      [400, 2.5],
      [200, 5.0],
      [400, 2.5],
    ]);
    const effort = bestEffortForDistance(stream, 1_000);
    expect(effort).not.toBeNull();
    expect(effort!.elapsedS).toBeCloseTo(200, 6);
    expect(effort!.startS).toBeCloseTo(400, 6);
    expect(effort!.endS).toBeCloseTo(600, 6);
  });

  it('interpolates accurately on coarse samples whether anchored at start or end', () => {
    // Coarse samples: 0..60s covers 300m (5 m/s), 60..210s covers 900m (6 m/s), 210..310s covers 200m (2 m/s).
    // Fastest 1000 m ends at t=210s (distance 1200 m), starting at distance 200 m -> t = 40 s -> elapsed = 170 s.
    const stream: ActivityStream = {
      time: [0, 60, 210, 310],
      distance: [0, 300, 1200, 1400],
    };
    const effort = bestEffortForDistance(stream, 1_000);
    expect(effort).not.toBeNull();
    expect(effort!.elapsedS).toBeCloseTo(170, 6);
    expect(effort!.startS).toBeCloseTo(40, 6);
    expect(effort!.endS).toBeCloseTo(210, 6);
  });

  it('counts pauses inside a window as elapsed time', () => {
    // 500 m in 100 s, then a 120 s standing pause, then 500 m in 100 s -> 1 km takes 320 s elapsed.
    const stream: ActivityStream = {
      time: [0, 100, 220, 320],
      distance: [0, 500, 500, 1000],
    };
    const effort = bestEffortForDistance(stream, 1_000);
    expect(effort).not.toBeNull();
    expect(effort!.elapsedS).toBeCloseTo(320, 6);
  });

  it('returns null when the stream is shorter than the target distance or lacks distance data', () => {
    expect(bestEffortForDistance({ time: [0, 100], distance: [0, 999] }, 1_000)).toBeNull();
    expect(bestEffortForDistance({ time: [0, 100] }, 1_000)).toBeNull();
    expect(bestEffortForDistance({ time: [0], distance: [2000] }, 1_000)).toBeNull();
  });

  it('unwraps device distance counter resets while rejecting small backward jitter and single-sample zero glitches', () => {
    // True device counter reset: 0..900 m in 180 s (5 m/s), counter resets to 0 at t=181 s, then 0..900 m in 180 s.
    const resetStream: ActivityStream = {
      time: [0, 180, 181, 361],
      distance: [0, 900, 0, 900],
    };
    const resetEffort = bestEffortForDistance(resetStream, 1_000);
    expect(resetEffort).not.toBeNull();
    // 1000 m across the 1 s reset boundary at 5 m/s takes 200 s moving + 1 s reset = 201 s.
    expect(resetEffort!.elapsedS).toBeCloseTo(201, 6);

    // Small backward jitter (5 m dip) does not inflate distance beyond the true 1000 m.
    const jitterStream: ActivityStream = {
      time: [0, 100, 101, 102, 200],
      distance: [0, 500, 495, 505, 1000],
    };
    const jitterEffort = bestEffortForDistance(jitterStream, 1_000);
    expect(jitterEffort).not.toBeNull();
    expect(jitterEffort!.elapsedS).toBeCloseTo(200, 6);
    expect(bestEffortForDistance(jitterStream, 1_001)).toBeNull();

    // Single-sample zero glitch: [0, 900, 0, 905] at 1 s spacing must NOT become a 900 m teleport.
    const glitchStream: ActivityStream = {
      time: [0, 180, 181, 182],
      distance: [0, 900, 0, 905],
    };
    expect(bestEffortForDistance(glitchStream, 1_000)).toBeNull();

    // Zero glitch followed by a missing (null) sample must classify on observed samples, not interpolated midpoints.
    const nullAfterGlitchStream: ActivityStream = {
      time: [0, 180, 181, 182, 183],
      distance: [0, 900, 0, null, 905],
    };
    expect(bestEffortForDistance(nullAfterGlitchStream, 1_000)).toBeNull();

    // Sparse zero glitch (60 s interval lowering apparent recovery speed to ~15 m/s) must still be rejected.
    const sparseGlitchStream: ActivityStream = {
      time: [0, 180, 181, 241],
      distance: [0, 900, 0, 905],
    };
    expect(bestEffortForDistance(sparseGlitchStream, 1_000)).toBeNull();

    // Multi-sample counter reset with speed change (slow warm-up, reset to 0, faster segment climbing from low values).
    const multiSampleResetStream: ActivityStream = {
      time: [0, 360, 361, 461, 561],
      distance: [0, 900, 0, 500, 1_000],
    };
    const multiResetEffort = bestEffortForDistance(multiSampleResetStream, 1_000);
    expect(multiResetEffort).not.toBeNull();
    expect(multiResetEffort!.elapsedS).toBeCloseTo(200, 6);
  });

  it('computes exact full-stream best effort around a pause in a long (>500 sample) stream', () => {
    // 400 s easy (2.5 m/s = 1000 m), 120 s pause (0 m/s), 200 s fast surge (5 m/s = 1000 m), 480 s easy (2.5 m/s = 1200 m).
    // Total = 1201 samples (> 500 LTTB preview points).
    const stream = piecewiseStream([
      [400, 2.5],
      [120, 0],
      [200, 5.0],
      [480, 2.5],
    ]);
    expect(stream.time.length).toBe(1201);
    const effort = bestEffortForDistance(stream, 1_000);
    expect(effort).not.toBeNull();
    expect(effort!.elapsedS).toBeCloseTo(200, 6);
    expect(effort!.startS).toBeCloseTo(520, 6);
    expect(effort!.endS).toBeCloseTo(720, 6);
  });
});

describe('bestEffortsForDistances', () => {
  it('computes sport-agnostic efforts for ALL_STANDARD_EFFORT_DISTANCES_M and matches current sport on aggregation', () => {
    const stream: ActivityStream = { time: [0, 2500], distance: [0, 25_000] };
    const stored = bestEffortsForDistances(stream, ALL_STANDARD_EFFORT_DISTANCES_M);
    expect(stored.map((e) => e.distanceM)).toEqual([400, 1_000, 5_000, 10_000, 20_000, 21_097.5]);

    const asRide = computePersonalRecords([
      {
        id: '00000000-0000-4000-8000-000000000010',
        sport: 'ride',
        startedAt: '2026-10-01T08:00:00.000Z',
        title: 'Reclassified ride',
        durationS: 2500,
        distanceM: 25_000,
        elevationGainM: null,
        bestEfforts: stored,
      },
    ]);
    expect(asRide.map((r) => r.category)).toEqual(['best_20k', 'longest_distance', 'longest_duration']);
    expect(asRide[0]!.value).toBeCloseTo(2000, 6);
  });
});

describe('bestEffortsFromStream', () => {
  it('computes run standard distances up to the stream length', () => {
    // 10.2 km steady run at 4 m/s (250 s/km).
    const stream: ActivityStream = { time: [0, 2550], distance: [0, 10_200] };
    const efforts = bestEffortsFromStream(stream, 'run');
    expect(efforts.map((e) => e.category)).toEqual(['best_1k', 'best_5k', 'best_10k']);
    expect(efforts[0]!.elapsedS).toBeCloseTo(250, 6);
    expect(efforts[1]!.elapsedS).toBeCloseTo(1250, 6);
    expect(efforts[2]!.elapsedS).toBeCloseTo(2500, 6);
  });

  it('computes half marathon and marathon efforts for long runs', () => {
    const stream: ActivityStream = { time: [0, 10_800], distance: [0, 43_200] };
    const efforts = bestEffortsFromStream(stream, 'run');
    expect(efforts.map((e) => e.category)).toEqual([
      'best_1k',
      'best_5k',
      'best_10k',
      'best_half_marathon',
      'best_marathon',
    ]);
    expect(efforts[3]!.elapsedS).toBeCloseTo(21_097.5 / 4, 4);
    expect(efforts[4]!.elapsedS).toBeCloseTo(42_195 / 4, 4);
  });

  it('computes ride (20k, 40k) and swim (400m, 1000m) distances and none for hike', () => {
    const ride = bestEffortsFromStream({ time: [0, 4500], distance: [0, 45_000] }, 'ride');
    expect(ride.map((e) => e.category)).toEqual(['best_20k', 'best_40k']);
    expect(ride[0]!.elapsedS).toBeCloseTo(2000, 6);
    expect(ride[1]!.elapsedS).toBeCloseTo(4000, 6);

    const swim = bestEffortsFromStream({ time: [0, 1200], distance: [0, 1200] }, 'swim_pool');
    expect(swim.map((e) => e.category)).toEqual(['best_400m', 'best_1000m']);
    expect(swim[0]!.elapsedS).toBeCloseTo(400, 6);
    expect(swim[1]!.elapsedS).toBeCloseTo(1000, 6);

    expect(bestEffortsFromStream({ time: [0, 3600], distance: [0, 10_000] }, 'hike')).toEqual([]);
  });
});

describe('computePersonalRecords', () => {
  it('aggregates stream best efforts and summary-level records across sports', () => {
    const activities: ActivityRecordInput[] = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        sport: 'run',
        startedAt: '2026-10-01T08:00:00.000Z',
        title: 'Fast 5k',
        durationS: 1200,
        distanceM: 5_000,
        elevationGainM: 40,
        stream: { time: [0, 1200], distance: [0, 5_000] },
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        sport: 'run',
        startedAt: '2026-10-10T08:00:00.000Z',
        title: 'Long trail run',
        durationS: 5400,
        distanceM: 15_000,
        elevationGainM: 420,
        // No stream: contributes summary records only.
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        sport: 'ride',
        startedAt: '2026-10-12T08:00:00.000Z',
        title: 'Mountain ride',
        durationS: 7200,
        distanceM: 60_000,
        elevationGainM: 1200,
        stream: { time: [0, 7200], distance: [0, 60_000] },
      },
    ];

    const records = computePersonalRecords(activities);
    expect(records).toEqual([
      {
        sport: 'run',
        category: 'best_1k',
        unit: 'seconds',
        value: 240,
        distanceM: 1000,
        activityId: '00000000-0000-4000-8000-000000000001',
        activityTitle: 'Fast 5k',
        achievedAt: '2026-10-01T08:00:00.000Z',
      },
      {
        sport: 'run',
        category: 'best_5k',
        unit: 'seconds',
        value: 1200,
        distanceM: 5000,
        activityId: '00000000-0000-4000-8000-000000000001',
        activityTitle: 'Fast 5k',
        achievedAt: '2026-10-01T08:00:00.000Z',
      },
      {
        sport: 'run',
        category: 'longest_distance',
        unit: 'metres',
        value: 15_000,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000002',
        activityTitle: 'Long trail run',
        achievedAt: '2026-10-10T08:00:00.000Z',
      },
      {
        sport: 'run',
        category: 'longest_duration',
        unit: 'seconds',
        value: 5400,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000002',
        activityTitle: 'Long trail run',
        achievedAt: '2026-10-10T08:00:00.000Z',
      },
      {
        sport: 'run',
        category: 'highest_elevation_gain',
        unit: 'metres',
        value: 420,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000002',
        activityTitle: 'Long trail run',
        achievedAt: '2026-10-10T08:00:00.000Z',
      },
      {
        sport: 'ride',
        category: 'best_20k',
        unit: 'seconds',
        value: 2400,
        distanceM: 20_000,
        activityId: '00000000-0000-4000-8000-000000000003',
        activityTitle: 'Mountain ride',
        achievedAt: '2026-10-12T08:00:00.000Z',
      },
      {
        sport: 'ride',
        category: 'best_40k',
        unit: 'seconds',
        value: 4800,
        distanceM: 40_000,
        activityId: '00000000-0000-4000-8000-000000000003',
        activityTitle: 'Mountain ride',
        achievedAt: '2026-10-12T08:00:00.000Z',
      },
      {
        sport: 'ride',
        category: 'longest_distance',
        unit: 'metres',
        value: 60_000,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000003',
        activityTitle: 'Mountain ride',
        achievedAt: '2026-10-12T08:00:00.000Z',
      },
      {
        sport: 'ride',
        category: 'longest_duration',
        unit: 'seconds',
        value: 7200,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000003',
        activityTitle: 'Mountain ride',
        achievedAt: '2026-10-12T08:00:00.000Z',
      },
      {
        sport: 'ride',
        category: 'highest_elevation_gain',
        unit: 'metres',
        value: 1200,
        distanceM: null,
        activityId: '00000000-0000-4000-8000-000000000003',
        activityTitle: 'Mountain ride',
        achievedAt: '2026-10-12T08:00:00.000Z',
      },
    ]);
  });

  it('breaks ties deterministically by earliest date and omits non-positive summary metrics', () => {
    const records = computePersonalRecords([
      {
        id: '00000000-0000-4000-8000-00000000000b',
        sport: 'swim_pool',
        startedAt: '2026-10-05T08:00:00.000Z',
        title: 'Later equal swim',
        durationS: 1800,
        distanceM: 1000,
        elevationGainM: 0,
      },
      {
        id: '00000000-0000-4000-8000-00000000000a',
        sport: 'swim_pool',
        startedAt: '2026-10-01T08:00:00.000Z',
        title: 'First swim',
        durationS: 1800,
        distanceM: 1000,
        elevationGainM: null,
      },
    ]);
    expect(records.map((r) => [r.category, r.activityId])).toEqual([
      ['longest_distance', '00000000-0000-4000-8000-00000000000a'],
      ['longest_duration', '00000000-0000-4000-8000-00000000000a'],
    ]);
  });

  it('returns an empty list for empty input', () => {
    expect(computePersonalRecords([])).toEqual([]);
  });

  it('keeps other sports (padel, HIIT …) out of personal records', () => {
    const padel: ActivityRecordInput = {
      id: '00000000-0000-4000-8000-000000000009',
      sport: 'other',
      startedAt: '2026-10-16T18:00:00.000Z',
      title: 'Padel',
      durationS: 5400,
      distanceM: 4_000,
      elevationGainM: null,
    };
    expect(computePersonalRecords([padel])).toEqual([]);
  });
});
