// The activity payload contract (ADR-0003 → The activity payload on the wire), against what the Swift client sends.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ACTIVITY_MAX_LAPS, ActivityData, SYNC_PUSH_MAX_BYTES } from '@enduva/contracts';

/** The JSON the generated Swift client encodes (apps/apple/EnduvaAPIClient/Tests/…/ActivityPayloadTests.swift). */
const swiftActivity: unknown = JSON.parse(
  readFileSync(new URL('fixtures/swift-activity.json', import.meta.url), 'utf8'),
);

const lap = (index: number) => ({
  index,
  kind: 'pool_length',
  startOffsetS: 1_234_567.891_234,
  durationS: 12_345.678_912,
  distanceM: 25.000_000_001,
  avgHeartRate: 145.123_456_789,
  avgSpeedMps: 0.812_345_678_9,
});

describe('ActivityData', () => {
  it('reads absent nullable fields as null, as the Swift client leaves them out', () => {
    const data = ActivityData.parse(swiftActivity);
    expect(data).toMatchObject({ title: null, distanceM: null, rpe: null, subType: null, device: null });
    expect(data.laps).toEqual([
      {
        index: 0,
        kind: 'pool_length',
        startOffsetS: 0,
        durationS: 31.5,
        distanceM: 25,
        avgHeartRate: null,
        avgSpeedMps: null,
      },
    ]);
  });

  it('keeps required fields required and refuses unknown ones', () => {
    const { sport: _sport, ...withoutSport } = swiftActivity as Record<string, unknown>;
    expect(ActivityData.safeParse(withoutSport).success).toBe(false);
    expect(ActivityData.safeParse({ ...(swiftActivity as object), addedLater: 1 }).success).toBe(false);
  });

  it('fits an activity with the most laps into one push body', () => {
    const laps = Array.from({ length: ACTIVITY_MAX_LAPS }, (_, i) => lap(i));
    const payload = { ...(swiftActivity as object), laps };
    expect(ActivityData.safeParse(payload).success).toBe(true);
    expect(ActivityData.safeParse({ ...payload, laps: [...laps, lap(ACTIVITY_MAX_LAPS)] }).success).toBe(false);
    const body = JSON.stringify({ mutations: [{ mutationId: randomUUID(), entity: 'activity', payload }] });
    expect(Buffer.byteLength(body)).toBeLessThan(SYNC_PUSH_MAX_BYTES / 4);
  });
});
