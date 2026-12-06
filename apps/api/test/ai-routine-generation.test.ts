// AI routine generation (task 2.11) against recorded fixtures: the rendered request matches its recording, and every
// program that leaves the server passes the volume limits: a valid answer as it is, an over-volume or partly invalid
// one repaired, an unusable one rejected, a malformed one retried once and then rejected.
import { RoutineData } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { type PlannedSession, programViolations, VOLUME_LIMITS } from '@enduva/domain';
import { describe, expect, it, vi } from 'vitest';

import { routineGenerationPrompt } from '../src/ai/prompts/routine-generation.js';
import { AiOutputInvalid, runPrompt } from '../src/ai/run.js';
import { generationInput, name, programDrafts } from '../src/ai/training/routine-generation.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { CHOICES, LIBRARY } from './routine-generation-fixtures.js';

vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));

const USER = '00000000-0000-4000-8000-000000000001';

async function generate(name: string, locale: 'en' | 'de' = 'en') {
  const model = replay(loadRecording(`routine-generation-${name}`, routineGenerationPrompt));
  const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, routineGenerationPrompt, {
    userId: USER,
    input: generationInput(CHOICES, LIBRARY),
    locale,
  });
  if (outcome.status !== 'done') throw new Error(outcome.status);
  return { outcome, calls: model.doGenerateCalls.length, program: programDrafts(outcome.output, CHOICES, LIBRARY) };
}

const muscles = new Map(LIBRARY.map((e) => [e.id, e.primaryMuscles]));
const slugOf = new Map(LIBRARY.map((e) => [e.id, e.slug]));

/** The drafts back in the planner's shape, to check them against the limits. */
function planned(routines: readonly RoutineData[]): PlannedSession[] {
  return routines.map((routine) => ({
    name: routine.name,
    exercises: routine.exercises.map((exercise) => ({
      exerciseId: exercise.exerciseId,
      sets: exercise.sets.length,
      reps: exercise.sets[0]!.reps!,
      repsMax: exercise.sets[0]!.repsMax,
      restS: exercise.restS!,
    })),
  }));
}

function expectWithinLimits(routines: readonly RoutineData[]) {
  for (const routine of routines) expect(RoutineData.parse(routine)).toEqual(routine);
  expect(
    programViolations(planned(routines), CHOICES.daysPerWeek, VOLUME_LIMITS.beginner, (id) => muscles.get(id)),
  ).toEqual([]);
}

describe('routine generation', () => {
  it.each(['en', 'de'] as const)('turns a valid %s answer into routine drafts as it is', async (locale) => {
    const { outcome, calls, program } = await generate(locale, locale);
    expect(calls).toBe(1);
    expect(outcome.prompt).toBe('routine-generation@1');
    expect(program!.name).toBe(locale === 'en' ? 'Full Body Basics' : 'Ganzkörper-Grundlagen');
    expect(program!.routines.map((r) => [r.name, r.sortOrder, r.folderId])).toEqual(
      locale === 'en'
        ? [
            ['Full Body A', 0, null],
            ['Full Body B', 1, null],
          ]
        : [
            ['Ganzkörper A', 0, null],
            ['Ganzkörper B', 1, null],
          ],
    );
    const first = program!.routines[0]!.exercises[0]!;
    expect(slugOf.get(first.exerciseId)).toBe('barbell-squat');
    expect(first.restS).toBe(120);
    expect(first.sets).toEqual(
      Array.from({ length: 3 }, () => ({
        kind: 'normal',
        reps: 8,
        repsMax: 12,
        weightKg: null,
        durationS: null,
        distanceM: null,
        rpe: null,
      })),
    );
    expectWithinLimits(program!.routines);
  });

  it('repairs an over-volume answer with unknown and repeated exercises to the limits', async () => {
    const { program } = await generate('over-volume');
    const routines = program!.routines;
    expect(routines.map((r) => r.name)).toEqual(['Push', 'Day 2']);
    expect(routines.map((r) => r.exercises.map((e) => [slugOf.get(e.exerciseId), e.sets.length]))).toEqual([
      [
        ['barbell-bench-press-medium-grip', 4],
        ['pushups', 4],
        ['standing-military-press', 4],
      ],
      [
        ['barbell-bench-press-medium-grip', 2],
        ['pushups', 2],
        ['barbell-squat', 3],
        ['romanian-deadlift', 3],
        ['pullups', 3],
        ['bent-over-barbell-row', 3],
      ],
    ]);
    const bench = routines[0]!.exercises[0]!;
    expect([bench.sets[0]!.reps, bench.sets[0]!.repsMax, bench.restS]).toEqual([1, 30, 30]);
    expectWithinLimits(routines);
  });

  it('rejects an answer with no usable exercise', async () => {
    expect((await generate('unusable')).program).toBeUndefined();
  });

  it('rejects an answer with fewer usable sessions than training days', async () => {
    const { outcome } = await generate('en');
    if (outcome.status !== 'done') throw new Error(outcome.status);
    const short = { ...outcome.output, sessions: outcome.output.sessions.slice(0, 1) };
    expect(programDrafts(short, CHOICES, LIBRARY)).toBeUndefined();
  });

  it('keeps model-supplied names valid database text', () => {
    expect(name('  Push\u0000Day\n', 'Day 1')).toBe('Push Day');
    expect(name('\u0000 ', 'Day 1')).toBe('Day 1');
    expect(name(`${'a'.repeat(99)}😀b`, 'Day 1')).toBe('a'.repeat(99));
    expect(name(`${'a'.repeat(98)}😀b`, 'Day 1')).toBe(`${'a'.repeat(98)}😀`);
    expect(name('x\ud800y', 'Day 1')).toBe('x\ufffdy');
  });

  it('retries a malformed answer once, then fails', async () => {
    await expect(generate('malformed')).rejects.toBeInstanceOf(AiOutputInvalid);
  });

  it('sends only the choices, the limits and the library keys', () => {
    const { prompt } = routineGenerationPrompt.render(generationInput(CHOICES, LIBRARY), 'en');
    for (const exercise of LIBRARY) {
      expect(prompt).toContain(exercise.slug);
      expect(prompt).not.toContain(exercise.id);
    }
    expect(prompt).not.toContain(USER);
  });
});
