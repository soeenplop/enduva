import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActivityLoadCard } from '../src/activities/ActivityLoadCard';
import { HeartRateZonesCard } from '../src/activities/HeartRateZonesCard';
import { LoadPanel } from '../src/training-load/LoadPanel';
import { ThresholdsContent } from '../src/training-load/ThresholdsSection';
import {
  clockToSpeed,
  derivedZoneBoundaries,
  formatThresholdValue,
  parseThresholdOverrideForm,
  speedToClock,
} from '../src/training-load/thresholds-format';

describe('threshold pace/speed formatting and form parsing', () => {
  it('converts running pace and swim CSS between m/s and mm:ss', () => {
    expect(speedToClock(4, 1000)).toBe('4:10');
    expect(clockToSpeed('04:10', 1000)).toBeCloseTo(4, 6);
    expect(speedToClock(1.25, 100)).toBe('1:20');
    expect(clockToSpeed('1:20', 100)).toBeCloseTo(1.25, 6);
    expect(clockToSpeed('04:60', 1000)).toBeNull();
    expect(clockToSpeed('00:00', 1000)).toBeNull();
    expect(formatThresholdValue('hrMax', 191.6)).toBe('192 bpm');
    expect(formatThresholdValue('thresholdSpeedMps', 4)).toBe('4:10 /km');
    expect(formatThresholdValue('cssMps', 1.25)).toBe('1:20 /100 m');
  });

  it('derives five-zone boundaries from HRR when resting HR is set, else % HRmax', () => {
    expect(derivedZoneBoundaries(200, 50)).toEqual([140, 155, 170, 185]);
    expect(derivedZoneBoundaries(200, null)).toEqual([120, 140, 160, 180]);
    expect(derivedZoneBoundaries(null, 50)).toBeNull();
  });

  it('validates threshold and custom HR zone boundary overrides', () => {
    const form = new FormData();
    form.set('validFrom', '2026-12-16');
    form.set('hrMax', '192');
    form.set('hrRest', '48');
    form.set('lthr', '169');
    form.set('thresholdPace', '04:10');
    form.set('cssPace', '01:40');
    form.set('zone1', '130');
    form.set('zone2', '148');
    form.set('zone3', '163');
    form.set('zone4', '178');

    const parsed = parseThresholdOverrideForm(form);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.validFrom).toBe('2026-12-16');
      expect(parsed.data).toEqual({
        hrMax: 192,
        hrRest: 48,
        lthr: 169,
        thresholdSpeedMps: 4,
        cssMps: 1,
        hrZoneBoundaries: [130, 148, 163, 178],
      });
    }

    // Incomplete zone boundaries (3 of 4) or non-ascending boundaries are rejected.
    const incomplete = new FormData();
    incomplete.set('validFrom', '2026-12-16');
    incomplete.set('hrMax', '190');
    incomplete.set('zone1', '130');
    incomplete.set('zone2', '148');
    incomplete.set('zone3', '163');
    expect(parseThresholdOverrideForm(incomplete).ok).toBe(false);

    const flat = new FormData();
    flat.set('validFrom', '2026-12-16');
    flat.set('zone1', '130');
    flat.set('zone2', '148');
    flat.set('zone3', '148');
    flat.set('zone4', '178');
    expect(parseThresholdOverrideForm(flat).ok).toBe(false);

    // Completely empty override is rejected.
    const empty = new FormData();
    empty.set('validFrom', '2026-12-16');
    expect(parseThresholdOverrideForm(empty).ok).toBe(false);
  });
});

describe('ThresholdsContent, ActivityLoadCard and HeartRateZonesCard', () => {
  it.each(['Estimated', 'Apple Health', 'Manual'])('renders %s zones and override history', (source) => {
    const bounds = [115, 135, 150, 165];
    const html = renderToStaticMarkup(
      createElement(ThresholdsContent, {
        thresholds: {
          date: '2026-12-16',
          values: {
            hrMax: 192,
            hrRest: 48,
            lthr: 171,
            thresholdSpeedMps: 4,
            cssMps: null,
            hrZoneBoundaries: source === 'Estimated' ? null : bounds,
          },
          estimated: ['lthr', 'thresholdSpeedMps'],
          overrides: [
            {
              validFrom: '2026-12-01',
              hrMax: 192,
              hrRest: 48,
              lthr: null,
              thresholdSpeedMps: null,
              cssMps: null,
              hrZoneBoundaries: source === 'Manual' ? bounds : null,
            },
          ],
        },
        hydrated: true,
        pending: false,
        deletingDate: null,
        onSave: () => {},
        onSelectOverride: () => {},
        onDeleteOverride: () => {},
      }),
    );
    expect(html).toContain('Active today (2026-12-16)');
    expect(html).toContain('192 bpm');
    expect(html).toContain('User-set');
    expect(html).toContain('Estimated');
    expect(html).toContain(source);
    expect(html).toContain('2026-12-01');
  });

  it('renders per-activity load value, unit, method, estimate badge and thresholds used', () => {
    const html = renderToStaticMarkup(
      createElement(ActivityLoadCard, {
        load: {
          model: 'trimp',
          value: 181.2,
          method: 'trimp',
          intensityFactor: 1.02,
          isEstimate: true,
          thresholds: [
            { key: 'hrMax', value: 192, isEstimate: false },
            { key: 'hrRest', value: 60, isEstimate: true },
          ],
        },
      }),
    );
    expect(html).toContain('181 TRIMP');
    expect(html).toContain('TRIMP^exp (heart rate)');
    expect(html).toContain('Estimated');
    expect(html).toContain('max heart rate 192 bpm, resting heart rate 60 bpm (estimated)');
    expect(html).toContain('/profile#thresholds');

    const unscored = renderToStaticMarkup(
      createElement(ActivityLoadCard, {
        load: { model: 'tss', value: null, method: null, intensityFactor: null, isEstimate: false, thresholds: [] },
      }),
    );
    expect(unscored).toContain('No training load');
  });

  it('renders custom HR zone basis and LoadPanel threshold link', () => {
    const zonesHtml = renderToStaticMarkup(
      createElement(HeartRateZonesCard, {
        zones: {
          basis: 'custom',
          isEstimate: false,
          hrMax: 192,
          hrRest: 48,
          totalSeconds: 600,
          zones: [{ zone: 1, minBpm: null, maxBpm: 130, seconds: 600, share: 1 }],
        },
      }),
    );
    expect(zonesHtml).toContain('Based on your custom heart-rate zones');

    const loadHtml = renderToStaticMarkup(
      createElement(LoadPanel, {
        view: {
          days: [],
          pending: false,
          model: 'trimp',
          formBands: { fresh: 8.75, fatigued: -17.5 },
          estimated: [],
          hasThresholds: false,
        },
        from: '2026-11-01',
        to: '2026-12-16',
      }),
    );
    expect(loadHtml).toContain('No thresholds set yet');
    expect(loadHtml).toContain('/profile#thresholds');
  });
});
