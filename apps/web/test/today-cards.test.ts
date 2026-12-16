import type {
  DailyNutritionTarget,
  DiaryDay,
  HevyStatus,
  PlanAdaptation,
  PlannedSession,
  WeeklySummary,
  WorkoutSummary,
} from '@enduva/api-client';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ActivityRow } from '../src/activities/model';
import { type RecentSession, weekMomentum } from '../src/today/model';
import type { TodayData } from '../src/today/TodayCards';

// The daily overview's cards (#674): filled from fixture data, and the empty states with their next steps.

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({
    to,
    hash,
    params,
    children,
  }: {
    to: string;
    hash?: string;
    params?: Record<string, string>;
    children: ReactNode;
  }) => {
    const path = Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to);
    return createElement('a', { href: hash === undefined ? path : `${path}#${hash}` }, children);
  },
}));

const { SlotState, SyncPill, TodayCards } = await import('../src/today/TodayCards');

const today = '2026-12-15';

const summary = (overrides: Partial<WeeklySummary['training']> = {}): WeeklySummary => ({
  weekStart: '2026-12-14',
  weekEnd: '2026-12-20',
  complete: false,
  training: {
    plan: { planned: 5, done: 2, skipped: 0, open: 3, completionPercent: 40 },
    sessions: 2,
    trainingDays: ['2026-12-14', '2026-12-15'],
    durationS: 7200,
    distanceM: 20_000,
    load: 120,
    loadModel: 'tss',
    unscoredSessions: 0,
    averageRpe: null,
    rpeRatings: 0,
    sports: [],
    strength: { workouts: 1, durationS: 3600, workingSets: 12, volumeKg: 5000 },
    fitness: { ctl: 48.4, ctlChange: 2.6, tsb: -12.3 },
    ...overrides,
  },
  nutrition: { daysLogged: 0, averageIntake: null, averageTarget: null, daysWithTarget: 0, daysOnTarget: 0 },
  highlights: [],
});

const noTargets = { durationS: null, distanceM: null, zone: null, workout: null };
const plannedSession = (overrides: Partial<PlannedSession>): PlannedSession => ({
  id: 'session',
  planId: 'plan',
  date: today,
  originalDate: null,
  sortOrder: 0,
  kind: 'endurance',
  sport: 'run',
  title: null,
  notes: null,
  targets: { ...noTargets, durationS: 2700, zone: 2 },
  routineId: null,
  status: 'planned',
  completedActivityId: null,
  completedWorkoutId: null,
  completionSource: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

const adaptation = {
  id: 'adaptation',
  planId: 'plan',
  weekStart: '2026-12-14',
  status: 'applied',
  trigger: 'scheduled',
  reasons: [],
  volumePercent: 80,
  maxZone: 2,
  summary: null,
  changes: [{ sessionId: 'easy-run', date: today, title: 'Easy run', before: noTargets, after: noTargets }],
  prompt: null,
  model: null,
  requestedAt: '2026-12-14T05:00:00Z',
  completedAt: '2026-12-14T05:00:01Z',
} as PlanAdaptation;

const target = { totalKcal: 2500, proteinG: 150, carbsG: 300, fatG: 80 } as DailyNutritionTarget;
const diaryDay = (entries: number, kcal: number) =>
  ({
    date: today,
    entries: Array.from({ length: entries }, (_, i) => ({ id: `e${i}` })),
    water: [],
    totals: { energyKcal: kcal, protein: 60, carbohydrate: 150, fat: 40 },
    waterMl: 0,
  }) as unknown as DiaryDay;

const run = {
  id: 'activity-1',
  sport: 'run',
  subType: null,
  title: 'Morning run',
  startedAt: '2026-12-14T07:00:00Z',
  durationS: 2700,
  movingTimeS: 2700,
  distanceM: 8500,
  elevationGainM: null,
  avgHeartRate: null,
  avgSpeedMps: null,
  pace: null,
  rpe: null,
  source: 'healthkit',
  device: null,
} as ActivityRow;
const legs = {
  id: 'workout-1',
  title: 'Legs',
  startedAt: '2026-12-15T18:00:00Z',
  endedAt: '2026-12-15T19:00:00Z',
  timeZone: 'Europe/Berlin',
  exerciseCount: 4,
} as WorkoutSummary;
const recent: RecentSession[] = [
  { kind: 'workout', id: legs.id, startedAt: legs.startedAt, workout: legs },
  { kind: 'activity', id: run.id, startedAt: run.startedAt, activity: run },
];

const render = (data: TodayData) => renderToStaticMarkup(createElement(TodayCards, { data }));

describe('TodayCards', () => {
  it('fills every card from the data', () => {
    const html = render({
      today,
      timeZone: 'Europe/Berlin',
      week: { summary: summary(), momentum: weekMomentum(['2026-12-14', '2026-12-15'], '2026-12-14', today) },
      plan: {
        hasPlan: true,
        sessions: [
          plannedSession({ id: 'easy-run', title: 'Easy run' }),
          plannedSession({ id: 'gym', kind: 'strength', sport: null, title: 'Full body', targets: noTargets }),
        ],
        adaptations: [adaptation],
      },
      nutrition: { day: diaryDay(3, 1250), target },
      recent,
      retry: () => {},
    });
    // Form and weekly goal.
    expect(html).toContain('-12');
    expect(html).toContain('Fatigued');
    expect(html).toContain('Fitness (CTL) 48 · +3 this week');
    expect(html).toContain('2 of 5 planned sessions');
    expect(html).toContain('Trained on 2 of 7 days this week');
    expect(html).toContain('href="/summary"');
    // Today's sessions, with the adapted one marked.
    expect(html).toContain('Easy run');
    expect(html).toContain('45 min · Z2');
    expect(html).toContain('Adapted');
    expect(html).toContain('Full body');
    expect(html).toContain('href="/plan"');
    // Nutrition against the targets.
    expect(html).toContain('1,250');
    expect(html).toContain('of 2,500 kcal');
    expect(html).toContain('60 / 150 g');
    expect(html).toContain('href="/nutrition"');
    // Recent sessions, newest first, each linking to its page.
    expect(html.indexOf('Legs')).toBeLessThan(html.indexOf('Morning run'));
    expect(html).toContain('href="/strength/workouts/workout-1"');
    expect(html).toContain('href="/endurance/activity-1"');
    expect(html).not.toContain('Loading');
  });

  it('shows honest empty states with a next step', () => {
    const html = render({
      today,
      timeZone: 'Europe/Berlin',
      week: {
        summary: summary({ plan: null, sessions: 0, fitness: null }),
        momentum: weekMomentum([], '2026-12-14', today),
      },
      plan: { hasPlan: false, sessions: [], adaptations: [] },
      nutrition: { day: diaryDay(0, 0), target: undefined },
      recent: [],
      retry: () => {},
    });
    expect(html).toContain('No training data yet');
    expect(html).toContain('href="/endurance/upload"');
    expect(html).toContain('0 sessions this week');
    expect(html).toContain('No training plan yet.');
    expect(html).toContain('href="/plan/new"');
    expect(html).toContain('href="/strength/log"');
    expect(html).toContain('Nothing logged today yet.');
    expect(html).toContain('href="/nutrition/add"');
    expect(html).toContain('href="/nutrition/goal"');
    expect(html).toContain('No sessions yet.');
  });

  it('says that nothing is planned today when a plan exists', () => {
    const html = render({
      today,
      timeZone: 'UTC',
      week: 'loading',
      plan: { hasPlan: true, sessions: [plannedSession({ date: '2026-12-16' })], adaptations: [] },
      nutrition: 'error',
      recent: 'loading',
      retry: () => {},
    });
    expect(html).toContain('Nothing planned today.');
    expect(html).not.toContain('href="/plan/new"');
    expect(html).toContain('Loading…');
    expect(html).toContain('couldn’t be loaded');
    // A failed card offers a retry of its own.
    expect(html.match(/<button[^>]*>Try again<\/button>/g)).toHaveLength(1);
  });

  it('wires the retry button to the card’s retry', () => {
    const retry = vi.fn();
    const element = SlotState({ slot: 'error', retry });
    const button = Children.toArray((element.props as { children: ReactNode }).children).find(
      (child): child is ReactElement<{ onClick: () => void }> => isValidElement(child) && child.type === 'button',
    );
    button!.props.onClick();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('asks for the health-data consent instead of showing health data', () => {
    const html = render({
      today,
      timeZone: 'UTC',
      week: 'consent',
      plan: { hasPlan: false, sessions: [], adaptations: [] },
      nutrition: 'consent',
      recent: 'consent',
      retry: () => {},
    });
    expect(html.match(/href="\/profile#consent-title"/g)).toHaveLength(3);
    expect(html).toContain('No training plan yet.');
  });
});

describe('SyncPill', () => {
  const hevy = (overrides: Partial<HevyStatus>) =>
    ({
      connected: true,
      importedAt: '2026-12-15T08:00:00Z',
      syncedAt: '2026-12-15T08:00:00Z',
      syncError: null,
      consentRequired: false,
      ...overrides,
    }) as HevyStatus;
  const pill = (status: HevyStatus | undefined, healthImport?: string) =>
    renderToStaticMarkup(createElement(SyncPill, { hevy: status, healthImport }));

  it('shows Hevy’s last sync while connected', () => {
    expect(pill(hevy({}))).toContain('Hevy synced');
    expect(pill(hevy({ syncError: 'invalid_key' }))).toContain('Hevy sync needs attention');
    expect(pill(hevy({}), '2026-12-15T09:00:00Z')).toContain('Hevy synced');
  });

  it('shows the latest Apple Health import without Hevy, and nothing without either', () => {
    expect(pill(undefined, '2026-12-15T09:00:00Z')).toContain('Apple Health: last import');
    expect(pill(hevy({ connected: false }), '2026-12-15T09:00:00Z')).toContain('href="/endurance"');
    expect(pill(hevy({ connected: false }))).toBe('');
    expect(pill(undefined)).toBe('');
  });
});
