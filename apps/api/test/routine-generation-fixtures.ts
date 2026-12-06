// The library and choices the routine generation recordings (test/fixtures/ai/routine-generation-*.json) were made with.
import type { RoutineGenerationRequest } from '@enduva/contracts';

import type { LibraryExercise } from '../src/ai/training/routine-generation.js';

const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

/** As `loadLibrary` returns it: by first primary muscle, then key. */
export const LIBRARY: LibraryExercise[] = [
  { id: id(1), slug: 'barbell-bench-press-medium-grip', primaryMuscles: ['chest'] },
  { id: id(2), slug: 'pushups', primaryMuscles: ['chest'] },
  { id: id(3), slug: 'romanian-deadlift', primaryMuscles: ['hamstrings'] },
  { id: id(4), slug: 'pullups', primaryMuscles: ['lats'] },
  { id: id(5), slug: 'bent-over-barbell-row', primaryMuscles: ['middle_back'] },
  { id: id(6), slug: 'barbell-squat', primaryMuscles: ['quadriceps', 'glutes'] },
  { id: id(7), slug: 'standing-military-press', primaryMuscles: ['shoulders'] },
];

export const CHOICES: RoutineGenerationRequest = {
  goal: 'general_fitness',
  daysPerWeek: 2,
  experience: 'beginner',
  equipment: ['barbell'],
};
