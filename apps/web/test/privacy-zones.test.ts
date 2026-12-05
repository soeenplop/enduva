import type { PrivacyZone } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { parsePrivacyZoneForm, privacyZonePatch } from '../src/shares/PrivacyZonesSection';

describe('privacy zone form helpers', () => {
  const formOf = (entries: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(entries)) form.set(k, v);
    return form;
  };

  it('validates valid privacy zone input and rejects invalid coordinates or radius outside contract bounds', () => {
    expect(
      parsePrivacyZoneForm(formOf({ label: '  Home  ', centerLat: '52.52', centerLng: '13.405', radiusM: '300' })),
    ).toEqual({
      ok: true,
      data: { label: 'Home', centerLat: 52.52, centerLng: 13.405, radiusM: 300 },
    });

    // Contract radius bounds are 100..5000 m (integer).
    expect(
      parsePrivacyZoneForm(formOf({ label: 'Home', centerLat: '52.52', centerLng: '13.405', radiusM: '50' })),
    ).toEqual({ ok: false });
    expect(
      parsePrivacyZoneForm(formOf({ label: 'Home', centerLat: '52.52', centerLng: '13.405', radiusM: '5001' })),
    ).toEqual({ ok: false });
    expect(
      parsePrivacyZoneForm(formOf({ label: 'Home', centerLat: '52.52', centerLng: '13.405', radiusM: '300.5' })),
    ).toEqual({ ok: false });
    expect(
      parsePrivacyZoneForm(formOf({ label: '   ', centerLat: '52.52', centerLng: '13.405', radiusM: '300' })),
    ).toEqual({ ok: false });
    expect(
      parsePrivacyZoneForm(formOf({ label: 'Home', centerLat: '91', centerLng: '13.405', radiusM: '300' })),
    ).toEqual({ ok: false });
    expect(
      parsePrivacyZoneForm(formOf({ label: 'Home', centerLat: '52.52', centerLng: '-181', radiusM: '300' })),
    ).toEqual({ ok: false });
  });

  it('extracts only changed fields for PATCH updates', () => {
    const current: PrivacyZone = {
      id: crypto.randomUUID(),
      label: 'Home',
      centerLat: 52.52,
      centerLng: 13.405,
      radiusM: 300,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    expect(privacyZonePatch({ label: 'Home', centerLat: 52.52, centerLng: 13.405, radiusM: 300 }, current)).toEqual({});
    expect(
      privacyZonePatch({ label: 'Home base', centerLat: 52.52, centerLng: 13.405, radiusM: 500 }, current),
    ).toEqual({ label: 'Home base', radiusM: 500 });
  });
});
