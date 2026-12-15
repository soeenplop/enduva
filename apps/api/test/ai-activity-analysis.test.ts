// The activity analysis prompt (task 1.9) against recorded fixtures: the rendered request of each language matches its
// recording, and the answer is validated and returned in that language.
import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { CONTEXT_MAX_CHARS } from '../src/ai/context/budget.js';
import { sessionContext, type StoredLap, type StoredSession } from '../src/ai/context/session.js';
import {
  ANALYSIS_DROP_ORDER,
  type AnalysisInput,
  activityAnalysisPrompt,
  analysisInput,
} from '../src/ai/prompts/activity-analysis.js';
import { runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';

const recorded = vi.hoisted(() => ({ usage: [] as unknown[] }));
vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async (query: unknown) => (recorded.usage.push(query), { rows: [] }) }),
}));

/** A 10 km trail run with device laps and kilometre splits, and every context block. */
const ANALYSIS_INPUT: AnalysisInput = {
  session: {
    sport: 'run',
    subType: 'trail',
    durationS: 3600,
    movingTimeS: 3450,
    distanceM: 10_000,
    elevationGainM: 121,
    avgHeartRate: 148,
    maxHeartRate: 171,
    pace: '5:45 min/km',
    avgCadence: 172,
    energyKcal: 690,
    rpe: 6,
    load: { value: 72.4, method: 'hrtss' },
    deviceLaps: [
      { durationS: 1720, distanceM: 5000, avgHeartRate: 143, pace: '5:44 min/km' },
      { durationS: 1730, distanceM: 5000, avgHeartRate: 153, pace: '5:46 min/km' },
    ],
    kmSplits: [
      { durationS: 345, distanceM: 1000, avgHeartRate: 140, pace: '5:45 min/km' },
      { durationS: 338, distanceM: 1000, avgHeartRate: 151, pace: '5:38 min/km' },
    ],
    heartRateZones: {
      basis: 'hr_reserve',
      isEstimate: false,
      boundsBpm: [133, 147, 161, 176],
      percent: [8, 42, 38, 12, 0],
    },
    drift: {
      firstHalf: { avgHeartRate: 143, pace: '5:44 min/km' },
      secondHalf: { avgHeartRate: 153, pace: '5:46 min/km' },
      decouplingPercent: 7.2,
    },
    bestEfforts: [{ distanceM: 5000, seconds: 1690 }],
  },
  comparableSessions: [
    {
      daysAgo: 6,
      distanceM: 9800,
      movingTimeS: 3290,
      pace: '5:36 min/km',
      avgHeartRate: 146,
      elevationGainM: 40,
      load: 64.1,
    },
  ],
  trainingLoad: {
    load: [
      { daysBefore: 0, ctl: 41.2, atl: 58.3, tsb: -14.6 },
      { daysBefore: 7, ctl: 39.8, atl: 44, tsb: -2.1 },
      { daysBefore: 28, ctl: 35.5, atl: 37.2, tsb: 0.4 },
    ],
    vo2max: { current: 49.8, earlier: 48.9 },
    thresholds: { hrMax: 189, hrRest: 49, lthr: 168, thresholdPace: '4:50 min/km' },
  },
  strength: [
    {
      hoursBefore: 19,
      durationMin: 58,
      workingSets: 16,
      volumeKg: 7840,
      muscles: { quadriceps: 7, glutes: 5, hamstrings: 4 },
      rpe: 8,
      load: 48.5,
    },
  ],
  weeklyHistory: [
    { weeksAgo: 0, sessions: 3, distanceKm: 26.4, movingHours: 2.6, load: 182, metresPerBeat: 1.19 },
    { weeksAgo: 1, sessions: 3, distanceKm: 24.1, movingHours: 2.4, load: 165, metresPerBeat: 1.21 },
  ],
  nutrition: {
    days: [
      {
        daysBefore: 0,
        mealsLogged: 3,
        entries: 7,
        kcal: 1650,
        targetKcal: 2550,
        proteinG: 85,
        targetProteinG: 125,
        proteinGPerKg: 1.2,
        carbsG: 180,
        targetCarbsG: 330,
      },
      {
        daysBefore: 1,
        mealsLogged: 4,
        entries: 9,
        kcal: 2380,
        targetKcal: 2400,
        proteinG: 120,
        targetProteinG: 120,
        proteinGPerKg: 1.7,
        carbsG: 290,
        targetCarbsG: 300,
      },
    ],
  },
  medication: [
    {
      substance: 'semaglutide',
      dose: 0.5,
      doseUnit: 'mg',
      frequency: 'weekly',
      startedDaysAgo: 60,
      endedDaysAgo: null,
      kcalEffect: 'fixed',
      kcalEffectValue: -300,
    },
  ],
  body: {
    weightWeeks: [
      { weeksAgo: 0, kg: 81.2 },
      { weeksAgo: 1, kg: 81.7 },
      { weeksAgo: 2, kg: 82.1 },
    ],
    latestWeight: { kg: 81.1, daysAgo: 1 },
    bodyFat: { percent: 19.5, daysAgo: 6, earlierPercent: 20.1 },
    goal: { type: 'lose', paceKgPerWeek: 0.5 },
  },
  personalRecords: [{ distanceM: 5000, seconds: 1580, daysAgo: 45 }],
};

describe('activity analysis prompt', () => {
  it.each(['en', 'de'] as const)('answers in %s, validated, with the prompt version and usage', async (locale) => {
    const recording = loadRecording(`activity-analysis-${locale}`, activityAnalysisPrompt);
    const model = replay(recording);
    const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, activityAnalysisPrompt, {
      userId: '00000000-0000-4000-8000-000000000001',
      input: ANALYSIS_INPUT,
      locale,
    });
    expect(outcome).toEqual({
      status: 'done',
      output: JSON.parse(recording.responses[0]!.text),
      prompt: 'activity-analysis@5',
      modelId: recording.modelId,
      usage: { inputTokens: recording.responses[0]!.inputTokens, outputTokens: recording.responses[0]!.outputTokens },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(recorded.usage.length).toBeGreaterThan(0);
  });

  it('sends none of the free-text fields, times, foods or the route', () => {
    const { prompt } = activityAnalysisPrompt.render(ANALYSIS_INPUT, 'en');
    for (const field of [
      'title',
      'description',
      'privateNotes',
      'notes',
      'startedAt',
      'timeZone',
      'device',
      'externalId',
      'name',
      'lat',
      'polyline',
      'customSubstance',
    ])
      expect(prompt).not.toContain(`"${field}"`);
  });

  it.each(['en', 'de'] as const)(
    'tells the model in %s not to add laps and splits up or restate the card',
    (locale) => {
      const { system, prompt } = activityAnalysisPrompt.render(ANALYSIS_INPUT, locale);
      expect(system).toMatch(locale === 'en' ? /never add them up/ : /zähle sie nie zusammen/);
      expect(system).toMatch(locale === 'en' ? /don't repeat them/ : /wiederhole sie nicht/);
      expect(system).toMatch(locale === 'en' ? /2–3 concrete recommendations/ : /2–3 konkrete Empfehlungen/);
      expect(system).toMatch(locale === 'en' ? /No medical advice/ : /Keine medizinischen/);
      expect(system).toMatch(locale === 'en' ? /Medication is context only/ : /Medikamente sind nur Kontext/);
      expect(prompt).toContain('"medication"');
      expect(prompt).toContain('"body"');
      expect(prompt).toContain('"deviceLaps"');
      expect(prompt).toContain('"kmSplits"');
    },
  );
});

const stored = (overrides: Partial<StoredSession> = {}): StoredSession => ({
  sport: 'run',
  sub_type: 'road',
  duration_s: 1717,
  moving_time_s: 1700,
  distance_m: 5330,
  elevation_gain_m: 12,
  avg_heart_rate: 151,
  max_heart_rate: 172,
  avg_speed_mps: 3.14,
  avg_cadence: 170,
  energy_kcal: 402,
  rpe: null,
  load_value: 41.3,
  load_method: 'hrtss',
  laps: [],
  splits: null,
  best_efforts: null,
  ...overrides,
});

const lap = (kind: string, startOffsetS: number, durationS: number, distanceM: number): StoredLap => ({
  kind,
  startOffsetS,
  durationS,
  distanceM,
  avgHeartRate: 150,
  avgSpeedMps: distanceM / durationS,
});

describe('analysis input within the size cap', () => {
  const big = (n: number) => Array.from({ length: n }, (_, i) => ({ daysAgo: i, distanceM: 5000, movingTimeS: 1500 }));

  it('drops the analysis blocks in ANALYSIS_DROP_ORDER', () => {
    const session = sessionContext(stored());
    const full = {
      session,
      comparableSessions: big(5) as never,
      trainingLoad: { vo2max: { current: 50, earlier: null } },
      strength: big(10) as never,
      weeklyHistory: big(8) as never,
      nutrition: { days: big(7) as never },
      medication: big(3) as never,
      body: { latestWeight: { kg: 80, daysAgo: 0 } },
      personalRecords: big(40) as never,
    };
    const size = (o: object) => JSON.stringify(o).length;
    const withoutRecords = size({ ...full, personalRecords: undefined });
    expect(Object.keys(analysisInput(full, withoutRecords))).not.toContain('personalRecords');
    expect(Object.keys(analysisInput(full, withoutRecords))).toContain('nutrition');
    expect(Object.keys(analysisInput(full, size({ ...full, personalRecords: undefined, body: undefined })))).toEqual([
      'session',
      'comparableSessions',
      'trainingLoad',
      'strength',
      'weeklyHistory',
      'nutrition',
      'medication',
    ]);
    expect(Object.keys(analysisInput(full, size({ session, comparableSessions: full.comparableSessions })))).toEqual([
      'session',
      'comparableSessions',
    ]);
    expect(ANALYSIS_DROP_ORDER.slice(0, 4)).toEqual(['personalRecords', 'body', 'medication', 'nutrition']);
    expect(ANALYSIS_DROP_ORDER.at(-1)).toBe('comparableSessions');
  });

  it('fits the largest possible session block within the default cap', () => {
    const many = (kind: string, distanceM: number) =>
      Array.from({ length: 100 }, (_, i) => ({ ...lap(kind, i * 999.99, 999.99, distanceM), avgHeartRate: 199.99 }));
    const session = sessionContext(
      stored({
        laps: [...many('device_lap', 12345.67), ...many('auto_km', 1000), ...many('pool_length', 25)],
        best_efforts: [1000, 5000, 10000, 21097.5, 42195].map((distanceM) => ({ distanceM, elapsedS: 99999.9 })),
      }),
      {
        heartRateZones: {
          basis: 'hr_reserve',
          isEstimate: true,
          boundsBpm: [111, 122, 133, 144],
          percent: [20, 20, 20, 20, 20],
        },
        drift: {
          firstHalf: { avgHeartRate: 150, avgSpeedMps: 3.33 },
          secondHalf: { avgHeartRate: 160, avgSpeedMps: 3.21 },
          decouplingPercent: 9.9,
        },
      },
    );
    expect(JSON.stringify(analysisInput({ session })).length).toBeLessThan(CONTEXT_MAX_CHARS / 2);
  });
});
