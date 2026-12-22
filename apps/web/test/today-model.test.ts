import type { PlannedSession, WorkoutSummary } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import type { ActivityRow } from '../src/activities/model';
import { formState, lastHealthImport, recentSessions, share, todaysSessions, weekMomentum } from '../src/today/model';

// The data shaping of the daily overview (#674).

const session = (overrides: Partial<PlannedSession>): PlannedSession => ({
  id: 'session',
  planId: 'plan',
  date: '2026-12-15',
  originalDate: null,
  sortOrder: 0,
  kind: 'endurance',
  sport: 'run',
  title: null,
  notes: null,
  targets: { durationS: null, distanceM: null, zone: null, workout: null },
  routineId: null,
  status: 'planned',
  completedActivityId: null,
  completedWorkoutId: null,
  completionSource: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

const activity = (id: string, startedAt: string) => ({ id, startedAt }) as ActivityRow;
const workout = (id: string, startedAt: string) => ({ id, startedAt }) as WorkoutSummary;

describe('todaysSessions', () => {
  it('splits today’s sessions by kind in their order and leaves out rest days and other days', () => {
    const sessions = [
      session({ id: 'b', sortOrder: 2 }),
      session({ id: 'a', sortOrder: 1 }),
      session({ id: 's', kind: 'strength', sport: null }),
      session({ id: 'r', kind: 'rest', sport: null }),
      session({ id: 'tomorrow', date: '2026-12-16' }),
    ];
    const { endurance, strength } = todaysSessions(sessions, '2026-12-15');
    expect(endurance.map((s) => s.id)).toEqual(['a', 'b']);
    expect(strength.map((s) => s.id)).toEqual(['s']);
  });
});

describe('formState', () => {
  it.each([
    [10, 'fresh'],
    [5, 'balanced'],
    [-10, 'balanced'],
    [-11, 'fatigued'],
  ] as const)('reads a TSB of %d on TSS as %s', (tsb, state) => {
    expect(formState(tsb, 'tss')).toBe(state);
  });

  it.each([
    [9, 'fresh'],
    [8, 'balanced'],
    [-17, 'balanced'],
    [-18, 'fatigued'],
  ] as const)('reads a TSB of %d on TRIMP^exp (bands × 1.75) as %s', (tsb, state) => {
    expect(formState(tsb, 'trimp')).toBe(state);
    // An unknown model reads like the default.
    expect(formState(tsb, 'future_model')).toBe(state);
  });
});

describe('weekMomentum', () => {
  it('marks the trained days, today and the days still to come', () => {
    const days = weekMomentum(['2026-12-14', '2026-12-15', '2026-12-01'], '2026-12-14', '2026-12-15');
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.trained)).toEqual([true, true, false, false, false, false, false]);
    expect(days.find((d) => d.isToday)?.day).toBe('2026-12-15');
    expect(days.filter((d) => d.isFuture).map((d) => d.day)[0]).toBe('2026-12-16');
  });
});

describe('share', () => {
  it('is the reached share, capped at 100, and 0 without a positive target', () => {
    expect(share(50, 200)).toBe(25);
    expect(share(300, 200)).toBe(100);
    expect(share(undefined, 200)).toBe(0);
    expect(share(50, 0)).toBe(0);
    expect(share(50, undefined)).toBe(0);
  });
});

describe('recentSessions', () => {
  it('merges activities and workouts newest first, at most the limit', () => {
    const recent = recentSessions(
      [activity('run', '2026-12-14T07:00:00Z'), activity('ride', '2026-12-10T07:00:00Z')],
      [workout('legs', '2026-12-15T18:00:00Z'), workout('push', '2026-12-12T18:00:00Z')],
      3,
    );
    expect(recent.map((r) => `${r.kind}:${r.id}`)).toEqual(['workout:legs', 'activity:run', 'workout:push']);
  });
});

describe('lastHealthImport', () => {
  it('is the latest import time of an Apple Health activity, whatever its start', () => {
    expect(
      lastHealthImport([
        { source: 'healthkit', createdAt: '2026-12-14T08:00:00Z' },
        { source: 'fit', createdAt: '2026-12-16T08:00:00Z' },
        { source: 'healthkit', createdAt: '2026-12-15T09:30:00Z' },
        { source: 'healthkit', createdAt: '2026-12-13T08:00:00Z' },
      ]),
    ).toBe('2026-12-15T09:30:00Z');
  });

  it('is undefined without an Apple Health activity', () => {
    expect(lastHealthImport([{ source: 'gpx', createdAt: '2026-12-14T08:00:00Z' }])).toBeUndefined();
    expect(lastHealthImport([])).toBeUndefined();
  });
});
