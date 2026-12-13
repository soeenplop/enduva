import { describe, expect, it } from 'vitest';

import {
  type Completion,
  daysBetween,
  fitsSession,
  isOpenSessionStatus,
  MATCH_LATE_DAYS,
  type MatchableSession,
  matchSession,
  matchWindow,
} from '../src/index.js';

const session = (id: string, overrides: Partial<MatchableSession> = {}): MatchableSession => ({
  id,
  date: '2026-12-10',
  sortOrder: 0,
  kind: 'endurance',
  sport: 'run',
  status: 'planned',
  linked: false,
  targetDurationS: null,
  targetDistanceM: null,
  routineId: null,
  ...overrides,
});
const run = (overrides: Partial<Extract<Completion, { kind: 'activity' }>> = {}): Completion => ({
  kind: 'activity',
  sport: 'run',
  localDate: '2026-12-10',
  durationS: 3600,
  distanceM: 10_000,
  ...overrides,
});
const workout = (overrides: Partial<Extract<Completion, { kind: 'workout' }>> = {}): Completion => ({
  kind: 'workout',
  localDate: '2026-12-10',
  durationS: 3600,
  routineId: null,
  ...overrides,
});

describe('matchSession', () => {
  it('matches an open session of the same day and sport', () => {
    expect(matchSession(run(), [session('a')])).toBe('a');
    expect(matchSession(run(), [session('a', { status: 'moved' })])).toBe('a');
  });

  it('never matches a done, skipped or linked session, a rest day or another kind', () => {
    expect(matchSession(run(), [session('a', { status: 'done' })])).toBeUndefined();
    expect(matchSession(run(), [session('a', { status: 'skipped' })])).toBeUndefined();
    expect(matchSession(run(), [session('a', { linked: true })])).toBeUndefined();
    expect(matchSession(run(), [session('a', { kind: 'rest', sport: null })])).toBeUndefined();
    expect(matchSession(run(), [session('a', { kind: 'strength', sport: null })])).toBeUndefined();
    expect(matchSession(workout(), [session('a')])).toBeUndefined();
  });

  it('needs the same sport, counting pool and open water swims as one', () => {
    expect(matchSession(run(), [session('a', { sport: 'ride' })])).toBeUndefined();
    expect(matchSession(run({ sport: 'hike' }), [session('a')])).toBeUndefined();
    expect(matchSession(run({ sport: 'swim_open_water' }), [session('a', { sport: 'swim_pool' })])).toBe('a');
    // The exact sport wins over the family.
    expect(
      matchSession(run({ sport: 'swim_pool' }), [
        session('a', { sport: 'swim_open_water' }),
        session('b', { sport: 'swim_pool', sortOrder: 1 }),
      ]),
    ).toBe('b');
  });

  it('matches a session one day late, never early, and prefers the same day', () => {
    expect(matchSession(run({ localDate: '2026-12-11' }), [session('a')])).toBe('a');
    expect(matchSession(run({ localDate: '2026-12-12' }), [session('a')])).toBeUndefined();
    expect(matchSession(run({ localDate: '2026-12-09' }), [session('a')])).toBeUndefined();
    expect(matchSession(run({ localDate: '2026-12-11' }), [session('a'), session('b', { date: '2026-12-11' })])).toBe(
      'b',
    );
  });

  it('picks the closest planned duration and distance, then the day’s order', () => {
    const sessions = [
      session('short', { targetDurationS: 1800, targetDistanceM: 5000 }),
      session('long', { targetDurationS: 3600, targetDistanceM: 10_000, sortOrder: 1 }),
    ];
    expect(matchSession(run(), sessions)).toBe('long');
    expect(matchSession(run({ durationS: 1700, distanceM: 4800 }), sessions)).toBe('short');
    expect(matchSession(run(), [session('b', { sortOrder: 1 }), session('a', { sortOrder: 0 })])).toBe('a');
    expect(matchSession(run(), [session('b'), session('a')])).toBe('a');
  });

  it('matches a workout to a strength session, its routine first', () => {
    const strength = (id: string, routineId: string | null, sortOrder = 0) =>
      session(id, { kind: 'strength', sport: null, routineId, sortOrder });
    expect(matchSession(workout(), [strength('a', null)])).toBe('a');
    expect(matchSession(workout({ routineId: 'r2' }), [strength('a', 'r1'), strength('b', 'r2', 1)])).toBe('b');
    expect(matchSession(workout({ localDate: '2026-12-11' }), [strength('a', null)])).toBe('a');
  });
});

describe('fitsSession', () => {
  it('ignores status and link but not kind, sport and day', () => {
    expect(fitsSession(run(), session('a', { status: 'done', linked: true }))).toBe(true);
    expect(fitsSession(run({ localDate: '2026-12-11' }), session('a'))).toBe(true);
    expect(fitsSession(run({ localDate: '2026-12-12' }), session('a'))).toBe(false);
    expect(fitsSession(run({ sport: 'ride' }), session('a'))).toBe(false);
    expect(fitsSession(workout(), session('a', { kind: 'strength', sport: null }))).toBe(true);
  });
});

describe('dates', () => {
  it('counts days across month ends and DST changes', () => {
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
    expect(daysBetween('2026-12-10', '2026-12-09')).toBe(-1);
  });

  it('opens the window MATCH_LATE_DAYS before the day', () => {
    expect(MATCH_LATE_DAYS).toBe(1);
    expect(matchWindow('2027-01-01')).toEqual({ from: '2026-12-31', to: '2027-01-01' });
  });

  it('knows the open statuses', () => {
    expect(['planned', 'moved', 'done', 'skipped'].filter(isOpenSessionStatus)).toEqual(['planned', 'moved']);
  });
});
