// The strength workout analysis prompt (#520) against recorded fixtures: the rendered request of each language matches
// its recording, the answer is validated and returned in that language, and the input fits the size cap.
import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { CONTEXT_MAX_CHARS } from '../src/ai/context/budget.js';
import { WORKOUT_MAX_EXERCISES, WORKOUT_MAX_SETS } from '../src/ai/context/workout.js';
import {
  WORKOUT_ANALYSIS_DROP_ORDER,
  type WorkoutAnalysisInput,
  workoutAnalysisInput,
  workoutAnalysisPrompt,
} from '../src/ai/prompts/workout-analysis.js';
import { runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';

vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));

/** A leg workout the day after a long run, with every context block. */
const WORKOUT_ANALYSIS_INPUT: WorkoutAnalysisInput = {
  workout: {
    durationMin: 62,
    workingSets: 9,
    volumeKg: 5555,
    rpe: 8,
    load: 52.3,
    avgHeartRate: 118,
    maxHeartRate: 160,
    energyKcal: 402,
    medianRestS: 165,
    muscles: {
      quadriceps: { sets: 6, volumeKg: 4515 },
      glutes: { sets: 3, volumeKg: 1315 },
      hamstrings: { sets: 3, volumeKg: 1040 },
    },
    exercises: [
      {
        name: 'Barbell Squat',
        equipment: 'barbell',
        primaryMuscles: ['quadriceps', 'glutes'],
        supersetGroup: null,
        warmupSets: 2,
        workingSets: 3,
        sets: [
          { kg: 100, reps: 5, rpe: 7 },
          { kg: 100, reps: 5, rpe: 8 },
          { kg: 105, reps: 3, rir: 1, kind: 'failure' },
        ],
        volumeKg: 1315,
        topWeightKg: 105,
        bestE1rmKg: 116.7,
        medianRestS: 180,
        newRecords: ['max_weight'],
      },
      {
        name: 'Leg Press',
        equipment: 'machine',
        primaryMuscles: ['quadriceps'],
        supersetGroup: null,
        warmupSets: 0,
        workingSets: 3,
        sets: [
          { kg: 160, reps: 7 },
          { kg: 160, reps: 7 },
          { kg: 160, reps: 6 },
        ],
        volumeKg: 3200,
        topWeightKg: 160,
        bestE1rmKg: 197.3,
        medianRestS: 150,
      },
      {
        name: null,
        equipment: 'machine',
        primaryMuscles: ['hamstrings'],
        supersetGroup: null,
        warmupSets: 0,
        workingSets: 3,
        sets: [
          { kg: 40, reps: 10 },
          { kg: 40, reps: 9 },
          { kg: 35, reps: 8 },
        ],
        volumeKg: 1040,
        topWeightKg: 40,
        bestE1rmKg: 53.3,
        medianRestS: 120,
        firstTime: true,
      },
    ],
  },
  progression: [
    {
      exercise: 0,
      previous: [
        { daysAgo: 4, workingSets: 3, topWeightKg: 100, bestE1rmKg: 116.7, volumeKg: 1500 },
        { daysAgo: 11, workingSets: 3, topWeightKg: 97.5, bestE1rmKg: 113.8, volumeKg: 1463 },
      ],
    },
    { exercise: 1, previous: [{ daysAgo: 4, workingSets: 3, topWeightKg: 160, bestE1rmKg: 197.3, volumeKg: 3360 }] },
  ],
  strengthOverview: {
    workoutsRecent: 8,
    workoutsPrevious: 7,
    muscles: [
      { muscle: 'quadriceps', setsRecent: 24, setsPrevious: 20, volumeKgRecent: 18_400, volumeKgPrevious: 15_100 },
      { muscle: 'chest', setsRecent: 24, setsPrevious: 22, volumeKgRecent: 14_200, volumeKgPrevious: 13_000 },
      { muscle: 'hamstrings', setsRecent: 6, setsPrevious: 6, volumeKgRecent: 2_100, volumeKgPrevious: 2_000 },
    ],
    exercises: [{ exercise: 'barbell_squat', e1rmKgRecent: 116.7, e1rmKgPrevious: 112 }],
  },
  recentEndurance: [
    { hoursBefore: 20, sport: 'run', durationMin: 95, distanceKm: 18.2, avgHeartRate: 146, load: 118.5 },
  ],
  trainingLoad: {
    load: [
      { daysBefore: 0, ctl: 48.1, atl: 71.4, tsb: -19.8 },
      { daysBefore: 7, ctl: 46.2, atl: 55, tsb: -6.3 },
      { daysBefore: 28, ctl: 41, atl: 42.5, tsb: -0.4 },
    ],
  },
  strength: [
    {
      hoursBefore: 96,
      durationMin: 55,
      workingSets: 14,
      volumeKg: 6100,
      muscles: { quadriceps: 6, chest: 6 },
      rpe: 7,
      load: 41,
    },
  ],
  nutrition: {
    days: [
      {
        daysBefore: 0,
        mealsLogged: 3,
        entries: 8,
        kcal: 2050,
        targetKcal: 2300,
        proteinG: 118,
        targetProteinG: 140,
        proteinGPerKg: 1.5,
        carbsG: 210,
        targetCarbsG: 260,
      },
    ],
    kcalTargetAdjustedForMedication: true,
  },
  medication: [
    {
      substance: 'tirzepatide',
      dose: 5,
      doseUnit: 'mg',
      frequency: 'weekly',
      startedDaysAgo: 70,
      endedDaysAgo: null,
      kcalEffect: 'percent',
      kcalEffectValue: -10,
    },
  ],
  body: {
    weightWeeks: [
      { weeksAgo: 0, kg: 78.9 },
      { weeksAgo: 1, kg: 79.5 },
    ],
    latestWeight: { kg: 78.8, daysAgo: 0 },
    goal: { type: 'lose', paceKgPerWeek: 0.5 },
  },
};

describe('workout analysis prompt', () => {
  it.each(['en', 'de'] as const)('answers in %s, validated, with the prompt version and usage', async (locale) => {
    const recording = loadRecording(`workout-analysis-${locale}`, workoutAnalysisPrompt);
    const model = replay(recording);
    const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, workoutAnalysisPrompt, {
      userId: '00000000-0000-4000-8000-000000000001',
      input: WORKOUT_ANALYSIS_INPUT,
      locale,
    });
    expect(outcome).toEqual({
      status: 'done',
      output: JSON.parse(recording.responses[0]!.text),
      prompt: 'workout-analysis@2',
      modelId: recording.modelId,
      usage: { inputTokens: recording.responses[0]!.inputTokens, outputTokens: recording.responses[0]!.outputTokens },
    });
  });

  it.each(['en', 'de'] as const)(
    'asks in %s for 2–3 recommendations, no medical advice, medication as context',
    (l) => {
      const { system } = workoutAnalysisPrompt.render(WORKOUT_ANALYSIS_INPUT, l);
      expect(system).toMatch(l === 'en' ? /2–3 concrete recommendations/ : /2–3 konkrete Empfehlungen/);
      expect(system).toMatch(l === 'en' ? /No medical advice/ : /Keine medizinischen/);
      expect(system).toMatch(l === 'en' ? /Medication is context only/ : /Medikamente sind nur Kontext/);
    },
  );

  it('sends none of the free-text fields or times', () => {
    const { prompt } = workoutAnalysisPrompt.render(WORKOUT_ANALYSIS_INPUT, 'en');
    for (const field of ['title', 'notes', 'startedAt', 'timeZone', 'customSubstance', 'source', 'routineId'])
      expect(prompt).not.toContain(`"${field}"`);
  });
});

describe('workout analysis input within the size cap', () => {
  const size = (o: object) => JSON.stringify(o).length;

  it('drops the blocks in WORKOUT_ANALYSIS_DROP_ORDER, keeping the workout', () => {
    const full = WORKOUT_ANALYSIS_INPUT;
    expect(Object.keys(workoutAnalysisInput(full))).toEqual([
      'workout',
      'progression',
      'strengthOverview',
      'recentEndurance',
      'trainingLoad',
      'strength',
      'nutrition',
      'medication',
      'body',
    ]);
    expect(Object.keys(workoutAnalysisInput(full, size({ ...full, body: undefined })))).not.toContain('body');
    expect(
      Object.keys(workoutAnalysisInput(full, size({ workout: full.workout, progression: full.progression }))),
    ).toEqual(['workout', 'progression']);
    expect(WORKOUT_ANALYSIS_DROP_ORDER.at(-1)).toBe('progression');
  });

  it('fits the largest possible workout block within the default cap', () => {
    const exercise = WORKOUT_ANALYSIS_INPUT.workout.exercises[0]!;
    const workout = {
      ...WORKOUT_ANALYSIS_INPUT.workout,
      exercises: Array.from({ length: WORKOUT_MAX_EXERCISES }, () => ({
        ...exercise,
        name: 'Single-Arm Dumbbell Romanian Deadlift on Bench',
        primaryMuscles: ['hamstrings', 'glutes', 'lower_back'],
        sets: Array.from({ length: WORKOUT_MAX_SETS }, () => ({
          kg: 222.5,
          reps: 12,
          durationS: 120,
          rpe: 9.5,
          rir: 1,
          kind: 'failure' as const,
        })),
        newRecords: ['max_weight', 'est_1rm', 'max_volume_set', 'max_reps'] as const,
      })),
    };
    expect(size(workoutAnalysisInput({ workout }))).toBeLessThan(CONTEXT_MAX_CHARS);
  });
});
