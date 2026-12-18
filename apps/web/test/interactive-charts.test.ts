import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InteractiveLineChart, InteractiveBarChart } from '../src/charts';
import { describe, it, expect } from 'vitest';
import { projectLineChart, nearestXIndex, stepZoomWindow, sliceTimeWindow, downsampleLttb } from '../src/charts';
describe('interactive charts', () => {
  it('projects each stream onto the same time axis at mobile and desktop widths', () => {
    for (const width of [260, 900]) {
      const chart = projectLineChart(
        [
          {
            id: 'hr',
            color: 'red',
            label: 'Heart rate',
            points: [
              { x: 10, y: 100 },
              { x: 60, y: 120 },
            ],
          },
        ],
        [0, 120],
        [80, 140],
        width,
        160,
      );
      expect(chart.pxToX(chart.xToPx(60))).toBeCloseTo(60);
      expect(nearestXIndex(chart.scrubStops, chart.xToPx(45))).toBe(1);
      expect(chart.scrubStops[1]?.x).toBeLessThan(width);
    }
  });
  it('keeps zoom anchored, excludes missing data and returns to the full extent', () => {
    const full = { startS: 0, endS: 120 };
    const zoom = stepZoomWindow(full, null, 0.5, 30);
    expect(zoom).toEqual({ startS: 15, endS: 75 });
    expect(sliceTimeWindow([{ timeS: 0 }, { timeS: 60 }, { timeS: 90 }], zoom)).toEqual([{ timeS: 60 }]);
    expect(sliceTimeWindow([{ timeS: 0 }, { timeS: 90 }], zoom)).toEqual([]);
    expect(stepZoomWindow(full, zoom, 2)).toBeNull();
  });
  it('retains a short peak and endpoints in a large stream', () => {
    const data = Array.from({ length: 5000 }, (_, i) => ({ x: i, y: i === 2178 ? 100 : 1 }));
    const reduced = downsampleLttb(
      data,
      180,
      (p) => p.x,
      (p) => p.y,
    );
    expect(reduced).toHaveLength(180);
    expect(reduced[0]).toBe(data[0]);
    expect(reduced.at(-1)).toBe(data.at(-1));
    expect(reduced).toContain(data[2178]);
  });
});

it('keeps the cursor at the linked time but labels the observed sample and pre-mounts the announcer', () => {
  const axis = { ariaLabel: 'Pulse', xTicks: [], yTicks: [], formatYTick: String };
  const html = renderToStaticMarkup(
    createElement(InteractiveLineChart, {
      ...axis,
      activeX: 20,
      xDomain: [0, 120],
      yDomain: [0, 200],
      formatTooltipHeading: (t) => 'Time ' + t,
      series: [{ id: 'hr', color: 'red', label: 'Pulse', points: [{ x: 60, y: 120 }] }],
    }),
  );
  expect(html).toContain('Time 60');
  expect(html).not.toContain('Time 20');
  expect(html).toContain('data-chart-crosshair');
  expect(html).toContain('aria-live="polite" aria-atomic="true"></span>');
  const bar = renderToStaticMarkup(
    createElement(InteractiveBarChart, { ...axis, seriesLabel: 'Load', maxValue: 100, bars: [] }),
  );
  expect(bar).toContain('aria-live="polite" aria-atomic="true"></span>');
});
