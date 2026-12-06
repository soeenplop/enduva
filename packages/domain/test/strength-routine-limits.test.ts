import { describe, expect, it } from 'vitest';

import {
  fitProgramToLimits,
  type PlannedExercise,
  type PlannedSession,
  programViolations,
  VOLUME_LIMITS,
  weeklySetsPerMuscle,
} from '../src/index.js';

const MUSCLES: Record<string, readonly string[]> = {
  squat: ['quadriceps', 'glutes'],
  bench: ['chest'],
  row: ['middle_back'],
  press: ['shoulders'],
  curl: ['biceps'],
  fly: ['chest'],
  dip: ['chest', 'triceps'],
  plank: [],
};
const musclesOf = (id: string) => MUSCLES[id];
const ex = (exerciseId: string, sets = 3, reps = 8, repsMax: number | null = 12, restS = 90): PlannedExercise => ({
  exerciseId,
  sets,
  reps,
  repsMax,
  restS,
});
const session = (name: string, ...exercises: PlannedExercise[]): PlannedSession => ({ name, exercises });
const beginner = VOLUME_LIMITS.beginner;

describe('programViolations', () => {
  it('accepts a sensible full-body program', () => {
    const program = [session('A', ex('squat'), ex('bench'), ex('row')), session('B', ex('squat'), ex('press'))];
    expect(programViolations(program, 2, beginner, musclesOf)).toEqual([]);
  });

  it('reports every kind of violation', () => {
    const program = [
      session('A', ex('squat', 9), ex('nope'), ex('bench', 3, 0), ex('bench'), ex('row', 3, 8, 6, 5)),
      session('B'),
    ];
    const kinds = programViolations(program, 1, beginner, musclesOf).map((v) => v.kind);
    expect(kinds).toEqual([
      'session_count',
      'sets_per_exercise',
      'unknown_exercise',
      'reps',
      'duplicate_exercise',
      'reps',
      'rest',
      'sets_per_session',
      'empty_session',
    ]);
  });

  it('sums weekly sets per primary muscle over all sessions', () => {
    const program = [session('A', ex('bench', 4), ex('dip', 4)), session('B', ex('fly', 4), ex('dip', 3))];
    expect(Object.fromEntries(weeklySetsPerMuscle(program, musclesOf))).toEqual({ chest: 15, triceps: 7 });
    expect(programViolations(program, 2, beginner, musclesOf)).toEqual([
      { kind: 'weekly_sets_per_muscle', muscle: 'chest', sets: 15 },
    ]);
  });
});

describe('fitProgramToLimits', () => {
  it('leaves a valid program unchanged', () => {
    const program = [session('A', ex('squat'), ex('bench')), session('B', ex('row'), ex('plank', 2, 1, null, 60))];
    expect(fitProgramToLimits(program, 2, beginner, musclesOf)).toEqual(program);
  });

  it('drops unknown and repeated exercises and clamps sets, reps and rest', () => {
    const program = [session('A', ex('nope'), ex('squat', 12, 0, 100, 900), ex('squat'), ex('bench', 0, 8, 5, 5))];
    expect(fitProgramToLimits(program, 3, beginner, musclesOf)).toEqual([
      session('A', ex('squat', 4, 1, 30, 300), ex('bench', 1, 8, null, 30)),
    ]);
  });

  it('cuts exercises, sessions and session sets to the limits', () => {
    const many = ['squat', 'bench', 'row', 'press', 'curl', 'fly', 'dip'].map((id) => ex(id, 4));
    const fitted = fitProgramToLimits(
      [session('A', ...many), session('B', ex('row')), session('C')],
      1,
      beginner,
      musclesOf,
    );
    expect(fitted).toHaveLength(1);
    expect(fitted[0]!.exercises.map((e) => e.exerciseId)).toEqual(['squat', 'bench', 'row', 'press', 'curl', 'fly']);
    expect(fitted[0]!.exercises.map((e) => e.sets)).toEqual([3, 3, 3, 3, 3, 3]);
  });

  it('takes sets off the last session that trains an over-volume muscle', () => {
    const program = [session('A', ex('bench', 4), ex('dip', 4)), session('B', ex('fly', 4), ex('dip', 3), ex('row'))];
    const fitted = fitProgramToLimits(program, 2, beginner, musclesOf);
    expect(fitted).toEqual([
      session('A', ex('bench', 4), ex('dip', 4)),
      session('B', ex('fly', 2), ex('dip', 2), ex('row')),
    ]);
  });

  it('drops sessions left empty and returns nothing when nothing is usable', () => {
    expect(fitProgramToLimits([session('A', ex('nope')), session('B', ex('row'))], 2, beginner, musclesOf)).toEqual([
      session('B', ex('row')),
    ]);
    expect(fitProgramToLimits([session('A', ex('nope'))], 2, beginner, musclesOf)).toEqual([]);
  });

  it('always yields a program without violations (generated inputs)', () => {
    const ids = [...Object.keys(MUSCLES), 'unknown'];
    let seed = 42;
    const next = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (const level of ['beginner', 'intermediate', 'advanced'] as const)
      for (let run = 0; run < 200; run++) {
        const days = 1 + next(6);
        const program = Array.from({ length: 1 + next(8) }, (_, s) =>
          session(
            `S${s}`,
            ...Array.from({ length: next(14) }, () =>
              ex(ids[next(ids.length)]!, next(10), next(40) - 2, next(3) === 0 ? null : next(40), next(600)),
            ),
          ),
        );
        const fitted = fitProgramToLimits(program, days, VOLUME_LIMITS[level], musclesOf);
        if (fitted.length > 0) expect(programViolations(fitted, days, VOLUME_LIMITS[level], musclesOf)).toEqual([]);
      }
  });
});
