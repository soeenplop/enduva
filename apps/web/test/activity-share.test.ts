import type { ActivityShare } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import {
  buildShareUrl,
  DEFAULT_SHARE_DRAFT,
  draftFromShare,
  isShareDirty,
  needsRoutePreview,
} from '../src/shares/ActivitySharePanel';

describe('activity share state helpers', () => {
  const activeShare: ActivityShare = {
    activityId: crypto.randomUUID(),
    token: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    includeRoute: true,
    includeHeartRate: false,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
  };

  it('defaults both route and heart rate to hidden when unshared and tracks dirty state', () => {
    expect(DEFAULT_SHARE_DRAFT).toEqual({ includeRoute: false, includeHeartRate: false });
    expect(draftFromShare(null)).toEqual({ includeRoute: false, includeHeartRate: false });
    expect(draftFromShare(activeShare)).toEqual({ includeRoute: true, includeHeartRate: false });

    expect(isShareDirty(null, DEFAULT_SHARE_DRAFT)).toBe(true);
    expect(isShareDirty(activeShare, { includeRoute: true, includeHeartRate: false })).toBe(false);
    expect(isShareDirty(activeShare, { includeRoute: true, includeHeartRate: true })).toBe(true);
    expect(isShareDirty(activeShare, { includeRoute: false, includeHeartRate: false })).toBe(true);
  });

  it('requires a redacted preview only when a save would newly publish the route', () => {
    const routeOn = { includeRoute: true, includeHeartRate: false };
    const routeOff = { includeRoute: false, includeHeartRate: true };
    expect(needsRoutePreview(null, routeOn)).toBe(true);
    expect(needsRoutePreview(null, routeOff)).toBe(false);
    expect(needsRoutePreview({ ...activeShare, includeRoute: false }, routeOn)).toBe(true);
    expect(needsRoutePreview(activeShare, routeOn)).toBe(false);
    expect(needsRoutePreview(activeShare, routeOff)).toBe(false);
  });

  it('builds public share URLs cleanly with or without browser origin', () => {
    expect(buildShareUrl('tok_123')).toBe('/s/tok_123');
    expect(buildShareUrl('tok_123', 'https://app.enduva.de')).toBe('https://app.enduva.de/s/tok_123');
    expect(buildShareUrl('tok_123', 'https://app.enduva.de/')).toBe('https://app.enduva.de/s/tok_123');
  });
});
