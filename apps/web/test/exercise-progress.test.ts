import type { ExerciseProgress, ExerciseProgressSession } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { nice, progressChart, sessionsInRange } from '../src/strength/progress';

// `Link` needs a router; a plain anchor is enough for the static render.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children }: { params: { workoutId: string }; children: unknown }) =>
    createElement('a', { href: `/strength/workouts/${params.workoutId}` }, children as never),
}));
const { ProgressPanel } = await import('../src/strength/ExerciseProgress');

const W1 = '00000000-0000-4000-8000-0000000000a1';
const W2 = '00000000-0000-4000-8000-0000000000a2';
const W3 = '00000000-0000-4000-8000-0000000000a3';

const session = (
  workoutId: string,
  startedAt: string,
  est: number | null,
  volumeKg: number,
): ExerciseProgressSession => ({
  workoutId,
  startedAt,
  estOneRepMaxKg: est,
  maxWeightKg: est === null ? null : est * 0.85,
  volumeKg,
  maxReps: 8,
});

const fixture: ExerciseProgress = {
  exerciseId: '00000000-0000-4000-8000-000000000001',
  sessions: [
    session(W1, '2026-11-01T17:00:00.000Z', 100, 2000),
    session(W2, '2026-11-08T17:00:00.000Z', null, 0),
    session(W3, '2026-11-15T17:00:00.000Z', 112.5, 2400),
  ],
  records: [
    { kind: 'max_weight', value: 95, workoutId: W3, achievedAt: '2026-11-15T17:20:00.000Z' },
    { kind: 'est_1rm', value: 112.5, workoutId: W3, achievedAt: '2026-11-15T17:20:00.000Z' },
    { kind: 'max_volume_set', value: 800, workoutId: W1, achievedAt: '2026-11-01T17:10:00.000Z' },
    { kind: 'max_reps', value: 12, workoutId: W1, achievedAt: '2026-11-01T17:30:00.000Z' },
  ],
};

const box = { width: 110, height: 120, left: 10, right: 0, top: 10, bottom: 10 };

describe('progressChart', () => {
  it('places sessions by date on a niced axis from 0 and skips sessions without a value', () => {
    const chart = progressChart(fixture.sessions, 'estOneRepMaxKg', box);
    expect(chart.max).toBe(200);
    expect(chart.points.map((p) => [p.x, p.y, p.session.workoutId])).toEqual([
      [10, 60, W1],
      [110, 53.8, W3],
    ]);
    expect(chart.path).toBe('M10 60 L110 53.8');
    expect(chart.baseY).toBe(110);
  });

  it('leaves out empty volume and centres a single session', () => {
    const chart = progressChart([fixture.sessions[1]!, fixture.sessions[0]!], 'volumeKg', box);
    expect(chart.points.map((p) => [p.x, p.y])).toEqual([[60, 10]]);
    expect(progressChart([], 'volumeKg', box).points).toEqual([]);
  });

  it('nices the axis maximum', () => {
    expect([nice(0), nice(112.5), nice(2400), nice(3)]).toEqual([10, 200, 2500, 5]);
  });
});

describe('ProgressPanel', () => {
  it('shows the records with links to their workouts and both charts from fixture data', () => {
    const html = renderToStaticMarkup(createElement(ProgressPanel, { progress: fixture }));
    expect(html).toContain('Heaviest weight');
    expect(html).toContain('95 kg');
    expect(html).toContain('113 kg');
    expect(html).toContain('12 reps');
    expect(html).toContain(`href="/strength/workouts/${W3}"`);
    expect(html).toContain('data-chart="estOneRepMaxKg"');
    expect(html).toContain('data-chart="volumeKg"');
    expect(html).toContain('Estimated 1RM per workout: 2 workouts from Nov 1, 2026 to Nov 15, 2026, latest 113 kg');
    expect(html).toContain('Volume per workout: 2 workouts');
    expect(html.match(/<circle/g)).toHaveLength(2);
    expect(html.match(/<rect/g)).toHaveLength(2);
  });

  it('labels a one-session chart with a single date', () => {
    const html = renderToStaticMarkup(
      createElement(ProgressPanel, { progress: { ...fixture, sessions: [fixture.sessions[0]!] } }),
    );
    expect(html).toContain('Estimated 1RM per workout: 1 workout on Nov 1, 2026, 100 kg.');
    expect(html).not.toContain(' to Nov 1, 2026');
    expect(html.match(/<text[^>]*>Nov 1, 2026<\/text>/g)).toHaveLength(2);
  });

  it('invites to log the exercise without sessions', () => {
    const html = renderToStaticMarkup(
      createElement(ProgressPanel, { progress: { ...fixture, sessions: [], records: [] } }),
    );
    expect(html).toContain('Log this exercise in a workout');
    expect(html).not.toContain('<svg');
  });
});

it('uses the displayed calendar day for sessions spanning UTC midnight', () => {
  const sessions = [session(W1, '2026-11-01T23:30:00Z', 100, 500), session(W2, '2026-11-02T00:30:00Z', 110, 400)];
  expect(sessionsInRange(sessions, 1, 'Europe/Berlin')).toEqual(sessions);
  expect(sessionsInRange(sessions, 1, 'UTC')).toEqual([sessions[1]]);
});
