import { describe, expect, it } from 'vitest';

import {
  ActivityShareUpdate,
  PRIVACY_ZONE_MAX_RADIUS_M,
  PRIVACY_ZONE_MIN_RADIUS_M,
  PrivacyZoneCreate,
  PrivacyZoneUpdate,
} from '../src/index.js';

describe('share contracts', () => {
  it('defaults includeRoute and includeHeartRate to false', () => {
    expect(ActivityShareUpdate.parse({})).toEqual({ includeRoute: false, includeHeartRate: false });
    expect(ActivityShareUpdate.safeParse({ includeRoute: true, extra: 1 }).success).toBe(false);
  });

  it('validates privacy zone create and update bounds', () => {
    expect(
      PrivacyZoneCreate.parse({
        label: '  Home  ',
        centerLat: 52.52,
        centerLng: 13.4,
        radiusM: 300,
      }),
    ).toEqual({ label: 'Home', centerLat: 52.52, centerLng: 13.4, radiusM: 300 });

    expect(
      PrivacyZoneCreate.safeParse({
        label: '   ',
        centerLat: 52.52,
        centerLng: 13.4,
        radiusM: 300,
      }).success,
    ).toBe(false);
    expect(
      PrivacyZoneCreate.safeParse({
        label: 'Home\0',
        centerLat: 52.52,
        centerLng: 13.4,
        radiusM: 300,
      }).success,
    ).toBe(false);
    expect(
      PrivacyZoneCreate.safeParse({
        label: 'Too small',
        centerLat: 52.52,
        centerLng: 13.4,
        radiusM: PRIVACY_ZONE_MIN_RADIUS_M - 1,
      }).success,
    ).toBe(false);
    expect(
      PrivacyZoneCreate.safeParse({
        label: 'Too large',
        centerLat: 52.52,
        centerLng: 13.4,
        radiusM: PRIVACY_ZONE_MAX_RADIUS_M + 1,
      }).success,
    ).toBe(false);
    expect(PrivacyZoneUpdate.safeParse({}).success).toBe(false);
    expect(PrivacyZoneUpdate.parse({ radiusM: 500 })).toEqual({ radiusM: 500 });
  });
});
