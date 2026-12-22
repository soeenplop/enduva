import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LoadPanel } from '../src/training-load/LoadPanel';
import {
  type LoadDay,
  formAxis,
  loadForecast,
  loadLines,
  type LoadView,
  rangeOf,
  weeklyLoad,
} from '../src/training-load/model';

const day = (date: string, load: number, ctl = 0, atl = 0, tsb = 0): LoadDay => ({ date, load, ctl, atl, tsb });

describe('rangeOf', () => {
  it('ends today and spans the range, both ends inclusive', () => {
    expect(rangeOf('7d', '2026-12-03').from).toBe('2026-11-27');
    expect(rangeOf('30d', '2026-12-03').from).toBe('2026-11-04');
    expect(rangeOf('90d', '2026-12-03').from).toBe('2026-09-05');
    expect(rangeOf('6w', '2026-12-03')).toEqual({ from: '2026-10-23', to: '2026-12-03' });
    expect(rangeOf('1y', '2026-12-03')).toEqual({ from: '2025-12-04', to: '2026-12-03' });
  });
});

describe('weeklyLoad', () => {
  it('sums each ISO week (Monday first) and fills weeks without days with 0', () => {
    // 2026-11-16 and 2026-11-30 are Mondays; 2026-11-22 is the Sunday that closes the first week.
    const days = [day('2026-11-16', 50), day('2026-11-22', 30.5), day('2026-11-30', 80), day('2026-12-03', 20)];
    expect(weeklyLoad(days, '2026-11-16', '2026-12-03')).toEqual([
      { week: '2026-11-16', load: 80.5 },
      { week: '2026-11-23', load: 0 },
      { week: '2026-11-30', load: 100 },
    ]);
  });

  it('ignores days outside the range', () => {
    expect(weeklyLoad([day('2026-11-17', 40), day('2026-11-19', 60)], '2026-11-18', '2026-11-20')).toEqual([
      { week: '2026-11-16', load: 60 },
    ]);
  });
});

describe('loadLines', () => {
  const box = { width: 110, height: 120, left: 10, right: 0, top: 10, bottom: 10 };

  it('places days by date and shares a niced axis that includes a negative form', () => {
    const lines = loadLines(
      [day('2026-11-01', 0, 40, 60, -12), day('2026-11-11', 0, 45, 30, 15)],
      '2026-11-01',
      '2026-11-11',
      box,
    );
    expect(lines.xOf('2026-11-01')).toBe(10);
    expect(lines.xOf('2026-11-06')).toBe(60);
    expect(lines.yTicks.map((t) => t.value)).toEqual([100, 0, -20]);
    expect(lines.zeroY).toBe(93.3);
    expect(lines.paths.ctl.startsWith('M10 ')).toBe(true);
    expect(lines.paths.atl.split('L')).toHaveLength(2);
  });

  it('starts the axis at 0 without negative values', () => {
    const lines = loadLines([day('2026-11-01', 0, 3, 7, 0)], '2026-11-01', '2026-11-02', box);
    expect(lines.yTicks.map((t) => t.value)).toEqual([10, 5, 0]);
  });
});

const view = (overrides: Partial<LoadView> = {}): LoadView => ({
  days: [day('2026-11-30', 80, 40.4, 55.2, -9.6), day('2026-12-02', 60, 42, 50, -14.8)],
  pending: false,
  model: 'tss',
  formBands: { fresh: 5, fatigued: -10 },
  estimated: [],
  ...overrides,
});
const render = (v: LoadView) =>
  renderToStaticMarkup(createElement(LoadPanel, { view: v, from: '2026-11-20', to: '2026-12-03' }));

describe('LoadPanel (fixture data)', () => {
  it('shows the latest CTL/ATL/TSB, the chart, the weekly bars and the method label', () => {
    const html = render(view());
    expect(html).toContain('Fitness (CTL)');
    expect(html).toMatch(/Fatigue \(ATL\)<\/dt><dd[^>]*>50</);
    expect(html).toMatch(/Form \(TSB\)<\/dt><dd[^>]*>-15</);
    expect(html).toContain('role="img"');
    expect(html).toContain('Weekly load (TSS)');
    expect(html).toContain('Week of Nov 30: 140');
    expect(html).toContain('hrTSS (heart rate), rTSS (running pace), sTSS (swim pace) or sRPE');
    expect(html).toContain('The load uses thresholds you set.');
    expect(html).not.toContain('role="status"');
  });

  it('labels the unit and the methods of the TRIMP^exp model (#699)', () => {
    const html = render(view({ model: 'trimp', formBands: { fresh: 8.75, fatigued: -17.5 } }));
    expect(html).toContain('Weekly load (TRIMP)');
    expect(html).toContain('Load is in TRIMP (Banister’s TRIMP^exp)'.replace('’', '&#x27;'));
    expect(html).not.toContain('Load is in TSS points');
  });

  it('labels estimated thresholds', () => {
    expect(render(view({ estimated: ['hrMax', 'lthr'] }))).toContain(
      'Estimated thresholds (from your age or sessions, not set by you): max heart rate, threshold heart rate.',
    );
  });

  it('shows the recalculating state while a recompute is queued', () => {
    expect(render(view({ pending: true }))).toContain('<p role="status"');
  });

  it('shows the empty state without days', () => {
    const html = render(view({ days: [] }));
    expect(html).toContain('No training load yet.');
    expect(html).not.toContain('role="img"');
  });
});

it('applies plan estimates to closing load and next-day form and flags omissions', () => {
  const v = view({
    days: [day('2026-12-03', 90, 43, 80, 3)],
    plannedLoads: [{ date: '2026-12-04', load: 86, incomplete: true }],
  });
  const future = loadForecast(v, '2026-12-03');
  expect(future[0]).toEqual(day('2026-12-04', 86, 45, 81.5, -37));
  expect(future[1]?.tsb).toBe(-36.5);
  expect(render(v)).toContain('comparable training');
});

it('simulates rest and added load without changing the saved forecast', () => {
  const today = '2026-12-03';
  const v = view({
    days: [day(today, 90, 43, 80, 3)],
    plannedLoads: [{ date: '2026-12-04', load: 86, incomplete: false }],
  });
  const simulation = loadForecast(
    v,
    today,
    new Map([
      ['2026-12-04', 0],
      ['2026-12-05', 10],
    ]),
  );
  expect(simulation[0]).toEqual(day('2026-12-04', 0, 41, 60, -37));
  expect(simulation[1]?.tsb).toBe(-19);
  expect(simulation[1]?.load).toBe(10);
  expect(loadForecast(v, today)[0]?.load).toBe(86);
});

it('forecasts 14 unloaded days without changing history and skips pending or stale data', () => {
  const today = '2026-12-31';
  const v = view({ days: [day(today, 90, 43, 80, 3)] });
  const future = loadForecast(v, today);
  expect(future).toHaveLength(14);
  expect(future[0]).toEqual(day('2027-01-01', 0, 41, 60, -37));
  expect(future[1]?.tsb).toBe(-19);
  expect(future.at(-1)?.date).toBe('2027-01-14');
  expect(v.days).toEqual([day(today, 90, 43, 80, 3)]);
  expect(loadForecast({ ...v, pending: true }, today)).toEqual([]);
  expect(loadForecast(v, '2027-01-01')).toEqual([]);
});

it('keeps the recorded day selected and weekly totals unchanged across the forecast', () => {
  const html = render(view({ days: [day('2026-12-03', 90, 43, 80, 3)] }));
  expect(html).toContain('14 days without further training');
  expect(html).toContain('Week of Nov 30: 90');
  expect(html).toMatch(/datetime="2026-12-03"/i);
  expect(html).toContain('Dec 17');
  expect(html).not.toContain('Week of Dec 7');
});

it('spaces distinct whole labels across the form bands on low-load days', () => {
  const axis = formAxis([day('2026-12-03', 1, 1, 1, 0)], 5, -10);
  expect(axis).toEqual({ min: -15, max: 10, ticks: [-15, -10, -5, 0, 5, 10] });
});
