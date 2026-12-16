import type { WeeklySummary } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { nextSummaryWeek } from '../src/summary/navigation';
import { WeeklySummaryView } from '../src/summary/WeeklySummaryView';

// The weekly summary page (task 4.7): highlights, training and nutrition of a fixture week.

const summary = (overrides: Partial<WeeklySummary> = {}): WeeklySummary => ({
  weekStart: '2026-11-02',
  weekEnd: '2026-11-08',
  complete: true,
  training: {
    plan: { planned: 5, done: 4, skipped: 1, open: 0, completionPercent: 80 },
    sessions: 6,
    trainingDays: ['2026-11-02', '2026-11-03', '2026-11-05', '2026-11-07'],
    durationS: 19_800,
    distanceM: 68_500,
    load: 270,
    loadModel: 'trimp',
    unscoredSessions: 1,
    averageRpe: 6.5,
    rpeRatings: 4,
    sports: [
      { sport: 'run', sessions: 3, durationS: 8100, distanceM: 23_500 },
      { sport: 'ride', sessions: 1, durationS: 5400, distanceM: 45_000 },
    ],
    strength: { workouts: 2, durationS: 6300, workingSets: 33, volumeKg: 16_600 },
    fitness: { ctl: 51.7, ctlChange: 3.5, tsb: -6 },
  },
  nutrition: {
    daysLogged: 5,
    averageIntake: { kcal: 2440, proteinG: 145, carbsG: 250, fatG: 80 },
    averageTarget: { kcal: 2400, proteinG: 150, carbsG: 280, fatG: 75 },
    daysWithTarget: 5,
    daysOnTarget: 5,
  },
  highlights: ['kcal_on_target', 'unknown_future_code'],
  ...overrides,
});
const render = (s: WeeklySummary) =>
  renderToStaticMarkup(createElement(WeeklySummaryView, { summary: s, locale: 'en' }));

describe('WeeklySummaryView', () => {
  it('shows the fixture week', () => {
    const html = render(summary());
    expect(html).toContain('Energy intake on target.');
    expect(html).not.toContain('unknown_future_code');
    expect(html).toContain('4 of 5 planned sessions done (80 %).');
    expect(html).toContain('1 skipped.');
    expect(html).toContain('5 h 30 min');
    expect(html).toContain('68.5 km');
    expect(html).toContain('Load (TRIMP)');
    expect(html).toContain('Average RPE 6.5 (4 ratings)');
    expect(html).toContain('Run: 3 × · 2 h 15 min · 23.5 km');
    expect(html).toContain('Strength: 2 × · 1 h 45 min · 33 working sets · 16,600 kg volume');
    expect(html).toContain('Fitness (CTL) 51.7 (+3.5 this week) · form (TSB) -6.0');
    expect(html).toContain('2,440 kcal / 2,400 kcal');
    expect(html).toContain('Days within 10 % of the energy target: 5 of 5');
    expect(html).not.toContain('This week isn’t over yet');
  });

  it('shows an empty, unfinished week', () => {
    const html = render(
      summary({
        complete: false,
        training: {
          ...summary().training,
          plan: null,
          sessions: 0,
          durationS: 0,
          distanceM: 0,
          load: null,
          unscoredSessions: 0,
          averageRpe: null,
          rpeRatings: 0,
          sports: [],
          strength: { workouts: 0, durationS: 0, workingSets: 0, volumeKg: 0 },
          fitness: null,
        },
        nutrition: { daysLogged: 0, averageIntake: null, averageTarget: null, daysWithTarget: 0, daysOnTarget: 0 },
        highlights: ['no_training', 'no_nutrition'],
      }),
    );
    expect(html).toContain('This week isn’t over yet');
    expect(html).toContain('No planned sessions this week.');
    expect(html).toContain('No training recorded this week.');
    expect(html).toContain('Days logged: 0 of 7');
    expect(html).not.toContain('Strength:');
    expect(html).not.toContain('Fitness (CTL)');
  });

  it('formats swim distances in metres and singular counts', () => {
    const html = render(
      summary({
        training: {
          ...summary().training,
          plan: { planned: 1, done: 1, skipped: 0, open: 0, completionPercent: 100 },
          rpeRatings: 1,
          sports: [{ sport: 'swim_pool', sessions: 1, durationS: 1800, distanceM: 1500 }],
          strength: { workouts: 1, durationS: 3000, workingSets: 1, volumeKg: 100 },
        },
      }),
    );
    expect(html).toContain('Pool swim: 1 × · 30 min · 1,500 m');
    expect(html).toContain('1 of 1 planned session done (100 %).');
    expect(html).toContain('Average RPE 6.5 (1 rating)');
    expect(html).toContain('1 working set ·');
  });
});

describe('nextSummaryWeek', () => {
  it('steps to the next week only from a complete one', () => {
    expect(nextSummaryWeek({ weekStart: '2026-11-30', complete: true })).toBe('2026-12-07');
    expect(nextSummaryWeek({ weekStart: '2026-12-14', complete: false })).toBeUndefined();
  });
});
