// Hevy → Enduva mapping (#293), on the recorded fixtures (test/fixtures/hevy, shaped like Hevy's documented API).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { ProblemException } from '../src/problem/problem.js';

import { type HevyApi, HevyApiError, HevyExerciseTemplate, HevyRoutine, HevyWorkout } from '../src/hevy/hevy-api.js';
import {
  customExercise,
  HEVY_LIBRARY_SLUGS,
  libraryNames,
  librarySlug,
  mapRoutine,
  mapWorkout,
  text,
} from '../src/hevy/mapping.js';
import { fetchRoutines } from '../src/hevy/routines.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`fixtures/hevy/${name}`, import.meta.url), 'utf8'));
const [push, core] = (fixture('workouts.json') as unknown[]).map((w) => HevyWorkout.parse(w));
const [upper, cardio] = (fixture('routines.json') as { routines: unknown[] }).routines.map((r) => HevyRoutine.parse(r));
const [landmine] = (fixture('exercise_templates.json') as unknown[]).map((t) => HevyExerciseTemplate.parse(t));

describe('mapWorkout', () => {
  it('maps a workout with its exercises and sets, set types and supersets included', () => {
    const workout = mapWorkout(push!);
    expect(workout).toMatchObject({
      title: 'Push Day 💪',
      startedAt: '2026-11-30T17:00:00.000Z',
      endedAt: '2026-11-30T18:05:00.000Z',
      notes: 'Pushed myself to the limit today!',
    });
    expect(workout.exercises.map((e) => [e.templateId, e.sortOrder, e.supersetGroup, e.notes])).toEqual([
      ['79D0BB3A', 0, null, 'Paid closer attention to form today.'],
      ['422B08F1', 1, 0, null],
      ['2f5c1a1e-8f0b-4a6a-9b8f-1c2d3e4f5a6b', 2, 0, null],
    ]);
    expect(workout.exercises[0]!.sets).toEqual([
      {
        sortOrder: 0,
        kind: 'warmup',
        weightKg: 40,
        reps: 12,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: '2026-11-30T18:05:00.000Z',
      },
      expect.objectContaining({ sortOrder: 1, kind: 'normal', weightKg: 80, reps: 8, rpe: 8.5 }),
      expect.objectContaining({ sortOrder: 2, kind: 'failure', rpe: 10 }),
    ]);
    expect(workout.exercises[1]!.sets.map((s) => s.kind)).toEqual(['normal', 'drop']);
    expect(mapWorkout(core!).exercises[0]!.sets[0]).toMatchObject({ durationS: 90, weightKg: null, reps: null });
  });

  it('orders by index and drops what Enduva can’t store instead of failing', () => {
    const workout = mapWorkout({
      ...push!,
      title: '   ',
      description: '',
      end_time: '2026-11-30T16:00:00Z',
      exercises: [
        { ...push!.exercises[1]!, index: 5, superset_id: 500 },
        {
          ...push!.exercises[0]!,
          index: 1,
          sets: [
            {
              index: 1,
              type: 'mystery',
              weight_kg: -5,
              reps: 8.6,
              rpe: 11,
              distance_meters: 2e6,
              duration_seconds: NaN,
            },
            { index: 0, type: 'normal', weight_kg: 1200, reps: null, rpe: 0.5 },
          ],
        },
      ],
    });
    expect(workout).toMatchObject({ title: 'Hevy', notes: null, endedAt: workout.startedAt });
    expect(workout.exercises.map((e) => [e.templateId, e.supersetGroup])).toEqual([
      ['79D0BB3A', null],
      ['422B08F1', null],
    ]);
    expect(workout.exercises[0]!.sets).toEqual([
      expect.objectContaining({ sortOrder: 0, kind: 'normal', weightKg: null, reps: null, rpe: null }),
      expect.objectContaining({
        sortOrder: 1,
        kind: 'normal',
        weightKg: null,
        reps: 9,
        rpe: null,
        distanceM: null,
        durationS: null,
      }),
    ]);
  });

  it('falls back for inherited property names and fractional superset ids', () => {
    const [exercise] = push!.exercises;
    const workout = mapWorkout({
      ...push!,
      exercises: [
        {
          ...exercise!,
          superset_id: 1.5,
          sets: ['toString', '__proto__', 'constructor'].map((type, index) => ({ index, type, reps: 5 })),
        },
      ],
    });
    expect(workout.exercises[0]!.supersetGroup).toBeNull();
    expect(workout.exercises[0]!.sets.map((s) => s.kind)).toEqual(['normal', 'normal', 'normal']);
  });

  it('keeps at most 50 exercises', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ ...push!.exercises[0]!, index }));
    expect(mapWorkout({ ...push!, exercises: many }).exercises).toHaveLength(50);
  });
});

describe('exercises', () => {
  it('matches Hevy titles to library names, `Name (Equipment)` as `Equipment Name`', () => {
    expect(libraryNames('Squat (Barbell)')).toEqual(['squat (barbell)', 'barbell squat']);
    expect(libraryNames(' Plank ')).toEqual(['plank']);
    expect(librarySlug(libraryNames('Bench Press (Barbell)')[0]!)).toBe('barbell-bench-press-medium-grip');
    expect(librarySlug('constructor')).toBeUndefined();
    // Every key is a lower-case title, so lookups by libraryNames()[0] find it.
    for (const key of Object.keys(HEVY_LIBRARY_SLUGS)) expect(key).toBe(libraryNames(key)[0]);
  });

  it('turns a Hevy template into a custom exercise, and a title alone into a weight-and-reps one', () => {
    expect(customExercise('Landmine Press', landmine)).toEqual({
      name: 'Landmine Press',
      type: 'weight_reps',
      equipment: 'other',
      primaryMuscles: ['shoulders'],
      secondaryMuscles: ['chest', 'triceps'],
    });
    expect(
      customExercise('x', {
        id: 'A',
        title: 'Assisted Dip',
        type: 'bodyweight_assisted_reps',
        primary_muscle_group: 'upper_back',
        secondary_muscle_groups: ['upper_back', 'lats'],
        equipment: 'resistance_band',
      }),
    ).toEqual({
      name: 'Assisted Dip',
      type: 'assisted_bodyweight',
      equipment: 'bands',
      primaryMuscles: ['middle_back'],
      secondaryMuscles: ['lats'],
    });
    expect(customExercise('Mystery Lift', undefined)).toEqual({
      name: 'Mystery Lift',
      type: 'weight_reps',
      equipment: 'other',
      primaryMuscles: [],
      secondaryMuscles: [],
    });
    for (const key of ['toString', '__proto__', 'hasOwnProperty'])
      expect(customExercise('x', { id: 'A', title: 'X', type: key, equipment: key })).toMatchObject({
        type: 'weight_reps',
        equipment: 'other',
      });
    expect(text('x'.repeat(130), 120)).toHaveLength(120);
  });
});

describe('mapRoutine', () => {
  it('maps a routine with its exercises and target sets in order, rep ranges, rest and supersets included', () => {
    const routine = mapRoutine(upper!);
    expect(routine).toMatchObject({ name: 'Upper Body 💪', notes: null, dropped: [] });
    expect(routine.exercises.map((e) => [e.templateId, e.title, e.supersetGroup, e.restS, e.notes])).toEqual([
      ['79D0BB3A', 'Bench Press (Barbell)', null, 120, 'Focus on form. Go down to 90 degrees.'],
      ['422B08F1', 'Lateral Raise (Dumbbell)', 0, 60, null],
      ['2f5c1a1e-8f0b-4a6a-9b8f-1c2d3e4f5a6b', 'Landmine Press', 0, null, null],
    ]);
    const target = { durationS: null, distanceM: null, rpe: null };
    expect(routine.exercises[0]!.sets).toEqual([
      { kind: 'warmup', reps: 12, repsMax: null, weightKg: 40, ...target },
      { kind: 'normal', reps: 8, repsMax: null, weightKg: 80, ...target },
      // A range of one count is a plain target.
      { kind: 'drop', reps: 8, repsMax: null, weightKg: 60, ...target },
    ]);
    expect(routine.exercises[1]!.sets).toEqual([{ kind: 'normal', reps: 12, repsMax: 15, weightKg: 10, ...target }]);
    expect(routine.exercises[2]!.sets[0]).toMatchObject({ kind: 'failure', reps: 10, weightKg: 25 });
  });

  it('drops what Enduva routines can’t hold and names it', () => {
    const routine = mapRoutine(cardio!);
    expect(routine.dropped).toEqual(['custom_metric', 'folder', 'limits']);
    // A rest over an hour is dropped, the set's duration stays.
    expect(routine.exercises[0]).toMatchObject({ restS: null, sets: [{ durationS: 600, reps: null }] });
    expect(routine.exercises[1]).toMatchObject({ restS: 30, sets: [{ durationS: 60 }] });
  });

  it('keeps Enduva’s limits: 50 exercises, 50 sets, half-step RPE, a fallback name', () => {
    const set = { index: 0, type: 'unknown', reps: 5, rpe: 8.3 };
    const exercise = (index: number) => ({
      index,
      title: 'Squat (Barbell)',
      exercise_template_id: 'D04AC939',
      sets: Array.from({ length: 51 }, (_, i) => ({ ...set, index: i })),
    });
    const routine = mapRoutine(
      HevyRoutine.parse({
        id: 'r',
        title: ' ',
        updated_at: '2026-11-28T12:00:00Z',
        exercises: Array.from({ length: 51 }, (_, i) => exercise(i)),
      }),
    );
    expect(routine.name).toBe('Hevy');
    expect(routine.dropped).toEqual(['limits']);
    expect(routine.exercises).toHaveLength(50);
    expect(routine.exercises[0]!.sets).toHaveLength(50);
    expect(routine.exercises[0]!.sets[0]).toMatchObject({ kind: 'normal', reps: 5, rpe: 8.5 });
  });
});

describe('fetchRoutines', () => {
  const routine = (id: string) => ({ id, title: id, updated_at: '2026-11-28T12:00:00Z', exercises: [] });
  type Page = { page: number; page_count: number; routines: ReturnType<typeof routine>[] } | 'not_found';
  /** A Hevy client answering `pages[n - 1]` for page n, recording the pages asked for. */
  function hevyWith(pages: Page[]) {
    const asked: number[] = [];
    const api = {
      routines: (page: number) => {
        asked.push(page);
        const answer = pages[page - 1] ?? 'not_found';
        return answer === 'not_found' ? Promise.reject(new HevyApiError('not_found', 404)) : Promise.resolve(answer);
      },
    } as unknown as HevyApi;
    return { api, asked };
  }
  const broken = { name: 'HevyApiError', kind: 'unavailable' };

  it('reads every page to the last', async () => {
    const { api, asked } = hevyWith([
      { page: 1, page_count: 2, routines: [routine('a')] },
      { page: 2, page_count: 2, routines: [routine('b')] },
    ]);
    expect((await fetchRoutines(api)).map((r) => r.id)).toEqual(['a', 'b']);
    expect(asked).toEqual([1, 2]);
  });

  it('takes a 404 on page 1, or a page count of 0, as no routines', async () => {
    expect(await fetchRoutines(hevyWith(['not_found']).api)).toEqual([]);
    expect(await fetchRoutines(hevyWith([{ page: 1, page_count: 0, routines: [] }]).api)).toEqual([]);
    expect(await fetchRoutines(hevyWith([{ page: 1, page_count: 1, routines: [] }]).api)).toEqual([]);
  });

  it('stops when the pages don’t add up', async () => {
    const first = { page: 1, page_count: 3, routines: [routine('a')] };
    // The first page again instead of the second.
    await expect(fetchRoutines(hevyWith([first, first]).api)).rejects.toMatchObject(broken);
    // A page count growing with every answer.
    const growing = hevyWith([first, { page: 2, page_count: 4, routines: [routine('b')] }]);
    await expect(fetchRoutines(growing.api)).rejects.toMatchObject(broken);
    // A routine seen on an earlier page.
    const repeat = hevyWith([first, { page: 2, page_count: 3, routines: [routine('a')] }]);
    await expect(fetchRoutines(repeat.api)).rejects.toMatchObject(broken);
    // A 404 before the last page.
    await expect(fetchRoutines(hevyWith([first, 'not_found']).api)).rejects.toMatchObject(broken);
    // An empty page before the last, first or not.
    const empty = (page: number) => ({ page, page_count: 3, routines: [] });
    await expect(fetchRoutines(hevyWith([first, empty(2)]).api)).rejects.toMatchObject(broken);
    await expect(fetchRoutines(hevyWith([empty(1)]).api)).rejects.toMatchObject(broken);
  });

  it('refuses more than 100 pages after the first', async () => {
    const { api, asked } = hevyWith([{ page: 1, page_count: 101, routines: [routine('a')] }]);
    const error = await fetchRoutines(api).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemException);
    expect(error).toMatchObject({ code: 'hevy_routine_limit' });
    expect(asked).toEqual([1]);
  });
});
