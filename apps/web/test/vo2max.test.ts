import type { Vo2maxDay } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { vo2maxChart } from '../src/vo2max/model';
import { Vo2maxPanel } from '../src/vo2max/Vo2max';

const day = (date: string, value: number, source: Vo2maxDay['source'] = 'apple_health'): Vo2maxDay => ({
  date,
  value,
  source,
});

describe('vo2maxChart', () => {
  const box = { width: 110, height: 120, left: 10, right: 0, top: 10, bottom: 10 };

  it('places days by date, marks estimates and pads the axis to multiples of 5 with an even step count', () => {
    const chart = vo2maxChart(
      [day('2026-11-01', 48.2), day('2026-11-06', 51.4, 'estimate'), day('2026-11-11', 50)],
      '2026-11-01',
      '2026-11-11',
      box,
    );
    expect(chart.yTicks.map((t) => t.value)).toEqual([55, 50, 45]);
    expect(chart.points.map((p) => [p.x, p.estimate])).toEqual([
      [10, false],
      [60, true],
      [110, false],
    ]);
    expect(chart.points[2]!.y).toBe(chart.yTicks[1]!.y);
    expect(chart.path).toBe(`M10 ${chart.points[0]!.y} L60 ${chart.points[1]!.y} L110 ${chart.points[2]!.y}`);
  });

  it('leaves out days outside the range', () => {
    const chart = vo2maxChart([day('2026-10-31', 40), day('2026-11-02', 42)], '2026-11-01', '2026-11-03', box);
    expect(chart.points.map((p) => p.date)).toEqual(['2026-11-02']);
    expect(chart.yTicks.map((t) => t.value)).toEqual([50, 45, 40]);
  });
});

const render = (days: Vo2maxDay[]) =>
  renderToStaticMarkup(createElement(Vo2maxPanel, { trend: { days }, from: '2026-11-01', to: '2026-12-03' }));

describe('Vo2maxPanel (fixture data)', () => {
  it('shows the latest value, marks an estimate and explains the estimates in the legend', () => {
    const html = render([day('2026-11-10', 49.6), day('2026-12-01', 50.25, 'estimate')]);
    expect(html).toMatch(/Latest<\/dt><dd[^>]*>50\.3 /);
    expect(html).toContain('(estimate)');
    expect(html).toContain('role="img"');
    expect(html).toContain('2 days with a value. Latest: 50.3 ml/kg/min on Dec 1.');
    expect(html).toContain('Apple Health');
    expect(html).toContain('Hollow points are estimates');
  });

  it('does not mark a device value as an estimate', () => {
    expect(render([day('2026-12-01', 52)])).not.toContain('(estimate)');
  });

  it('shows the empty state without values', () => {
    const html = render([]);
    expect(html).toContain('No VO2max yet.');
    expect(html).not.toContain('role="img"');
  });
});
