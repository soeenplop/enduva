import type { HeartRateZoneDistribution, PersonalRecord } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatZoneBasis, formatZoneRange, HeartRateZonesCard } from '../src/activities/HeartRateZonesCard';
import { formatRecordValue, PersonalRecordsPanel, type RecordLinkRenderer } from '../src/activities/PersonalRecords';

const linkStub: RecordLinkRenderer = ({ activityId, ariaLabel, className, children }) =>
  createElement('a', { href: `/endurance/${activityId}`, 'aria-label': ariaLabel, className }, children);

const sampleZones = (overrides: Partial<HeartRateZoneDistribution> = {}): HeartRateZoneDistribution => ({
  basis: 'hr_reserve',
  isEstimate: false,
  hrMax: 190,
  hrRest: 50,
  totalSeconds: 1800,
  zones: [
    { zone: 1, minBpm: null, maxBpm: 134, seconds: 180, share: 0.1 },
    { zone: 2, minBpm: 134, maxBpm: 148, seconds: 360, share: 0.2 },
    { zone: 3, minBpm: 148, maxBpm: 162, seconds: 900, share: 0.5 },
    { zone: 4, minBpm: 162, maxBpm: 176, seconds: 270, share: 0.15 },
    { zone: 5, minBpm: 176, maxBpm: null, seconds: 90, share: 0.05 },
  ],
  ...overrides,
});

describe('HeartRateZonesCard', () => {
  it('renders five zones with bpm ranges, durations, percentages and HRR basis label', () => {
    const html = renderToStaticMarkup(createElement(HeartRateZonesCard, { zones: sampleZones() }));
    expect(html).toContain('Heart rate zones');
    expect(html).toContain('Based on heart-rate reserve (max 190 / rest 50 bpm)');
    expect(html).toContain('Z1 · Recovery');
    expect(html).toContain('Z2 · Endurance');
    expect(html).toContain('Z3 · Tempo');
    expect(html).toContain('Z4 · Threshold');
    expect(html).toContain('Z5 · Anaerobic');
    expect(html).toContain('&lt; 134 bpm');
    expect(html).toContain('148–162 bpm');
    expect(html).toContain('≥ 176 bpm');
    expect(html).toContain('15:00');
    expect(html).toContain('50%');
  });

  it('formats all threshold basis variants transparently', () => {
    expect(formatZoneBasis(sampleZones({ basis: 'hr_reserve', isEstimate: true }))).toBe(
      'Estimated via heart-rate reserve (max 190 / rest 50 bpm)',
    );
    expect(formatZoneBasis(sampleZones({ basis: 'max_hr', hrRest: null, isEstimate: false }))).toBe(
      'Based on max heart rate (190 bpm)',
    );
    expect(formatZoneBasis(sampleZones({ basis: 'max_hr', hrRest: null, isEstimate: true }))).toBe(
      'Estimated from max heart rate (190 bpm)',
    );
    expect(formatZoneBasis(sampleZones({ basis: 'observed_max_hr', hrRest: null, isEstimate: true }))).toBe(
      'Estimated from recorded max heart rate (190 bpm)',
    );
    expect(formatZoneRange({ minBpm: null, maxBpm: 114.6 })).toBe('< 115 bpm');
    expect(formatZoneRange({ minBpm: 114.6, maxBpm: 133.7 })).toBe('115–134 bpm');
    expect(formatZoneRange({ minBpm: 171.9, maxBpm: null })).toBe('≥ 172 bpm');
  });

  it('shows a clean empty state when no HR zone distribution is available', () => {
    const html = renderToStaticMarkup(createElement(HeartRateZonesCard, { zones: undefined }));
    expect(html).toContain('Heart rate zones');
    expect(html).toContain('No heart-rate time series was recorded for this activity.');
    expect(html).not.toContain('Z1 · Recovery');
  });
});

describe('PersonalRecordsPanel', () => {
  const records: PersonalRecord[] = [
    {
      sport: 'run',
      category: 'best_5k',
      unit: 'seconds',
      value: 1182,
      distanceM: 5000,
      activityId: '00000000-0000-4000-8000-000000000001',
      activityTitle: 'Lake tempo run',
      achievedAt: '2026-11-20T08:00:00.000Z',
    },
    {
      sport: 'ride',
      category: 'longest_distance',
      unit: 'metres',
      value: 64_500,
      distanceM: null,
      activityId: '00000000-0000-4000-8000-000000000002',
      activityTitle: 'Fjord ride',
      achievedAt: '2026-11-22T09:00:00.000Z',
    },
    {
      sport: 'hike',
      category: 'highest_elevation_gain',
      unit: 'metres',
      value: 840,
      distanceM: null,
      activityId: '00000000-0000-4000-8000-000000000003',
      activityTitle: null,
      achievedAt: '2026-11-24T10:00:00.000Z',
    },
  ];

  it('renders record cards with formatted values, pace, sport filter buttons and links to activity detail', () => {
    const html = renderToStaticMarkup(
      createElement(PersonalRecordsPanel, { records, timeZone: 'Europe/Berlin', renderLink: linkStub }),
    );
    expect(html).toContain('Fastest 5 km');
    expect(html).toContain('19:42');
    expect(html).toContain('3:56 min/km');
    expect(html).toContain('/endurance/00000000-0000-4000-8000-000000000001');
    expect(html).toContain('Longest distance');
    expect(html).toContain('64.5 km');
    expect(html).toContain('/endurance/00000000-0000-4000-8000-000000000002');
    expect(html).toContain('Highest elevation gain');
    expect(html).toContain('+840 m');
    expect(html).toContain('Filter personal records by sport');
  });

  it('formats distance, duration and elevation values per sport and locale', () => {
    expect(formatRecordValue(records[0]!, 'en')).toBe('19:42');
    expect(formatRecordValue(records[1]!, 'en')).toBe('64.5 km');
    expect(formatRecordValue(records[1]!, 'de')).toBe('64,5 km');
    expect(formatRecordValue(records[2]!, 'en')).toBe('+840 m');
  });

  it('renders a clean empty state when no records exist', () => {
    const html = renderToStaticMarkup(
      createElement(PersonalRecordsPanel, { records: [], timeZone: 'Europe/Berlin', renderLink: linkStub }),
    );
    expect(html).toContain('No personal records yet.');
  });
});
