import type { Exercise, ExerciseLocale } from '@enduva/api-client';
import { ExerciseEquipment, ExerciseForce, ExerciseMechanic, ExerciseMuscle, ExerciseType } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { card, Field, formText, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { createCustomExercise, updateCustomExercise } from './exercises.functions';
import { equipmentName, exerciseTypeName, forceName, keysOf, mechanicName, muscleName } from './labels';
import type { Outcome } from './outcome';
import { leaveOnSessionError, settle } from './queries';

/** The fields of a custom exercise, from the form. */
function readForm(form: FormData) {
  const muscles = (name: string) => ExerciseMuscle.array().catch([]).parse(form.getAll(name));
  return {
    name: formText(form, 'name').trim(),
    type: ExerciseType.catch('weight_reps').parse(formText(form, 'type')),
    equipment: ExerciseEquipment.catch('none').parse(formText(form, 'equipment')),
    primaryMuscles: muscles('primaryMuscles'),
    secondaryMuscles: muscles('secondaryMuscles'),
    mechanic: ExerciseMechanic.nullable()
      .catch(null)
      .parse(formText(form, 'mechanic') || null),
    force: ExerciseForce.nullable()
      .catch(null)
      .parse(formText(form, 'force') || null),
  };
}

function MuscleChecks({ name, legend, checked }: Readonly<{ name: string; legend: string; checked: string[] }>) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-small font-semibold">{legend}</legend>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        {keysOf(muscleName).map((muscle) => (
          <label key={muscle} className="flex min-h-8 items-center gap-2 text-small">
            <input type="checkbox" name={name} value={muscle} defaultChecked={checked.includes(muscle)} />
            {muscleName[muscle]()}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Creates a custom exercise (named in the page's language) or edits one: name, how it is logged, equipment, muscles,
 * mechanic and force. Calls `onSaved` with the saved exercise.
 */
export function ExerciseForm({
  userId,
  locale,
  exercise,
  onSaved,
  onCancel,
}: Readonly<{
  userId: string;
  locale: ExerciseLocale;
  exercise?: Exercise;
  onSaved: (exercise: Exercise) => void;
  onCancel: () => void;
}>) {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const [state, setState] = useState<'idle' | 'pending' | 'failed' | 'invalid'>('idle');

  async function submit(form: FormData) {
    const fields = readForm(form);
    if (fields.name === '') return setState('invalid');
    setState('pending');
    const result: Outcome<Exercise> = await settle(
      exercise === undefined
        ? createCustomExercise({ data: { userId, exercise: { locale, ...fields } } })
        : updateCustomExercise({ data: { userId, id: exercise.id, patch: fields } }),
    );
    if (!result.ok) {
      if (leaveOnSessionError(result.error, '/strength/exercises')) return;
      return setState(result.error === 'invalid' ? 'invalid' : 'failed');
    }
    void queryClient.invalidateQueries({ queryKey: ['exercises', userId] });
    onSaved(result.data);
  }

  const optional = (value: string, label: string) => (
    <option key={value} value={value}>
      {label}
    </option>
  );
  return (
    <form
      aria-labelledby="exercise-form-title"
      className={`${card} flex flex-col gap-4`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <h2 id="exercise-form-title" className="text-lead font-bold">
        {exercise === undefined ? m.exercise_new_title() : m.exercise_edit_title()}
      </h2>
      <Field label={m.exercise_name()} name="name" required maxLength={120} defaultValue={exercise?.name ?? ''} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={m.exercise_type()}
          control={(id) => (
            <select id={id} name="type" className={selectControl} defaultValue={exercise?.type ?? 'weight_reps'}>
              {keysOf(exerciseTypeName).map((t) => optional(t, exerciseTypeName[t]()))}
            </select>
          )}
        />
        <Field
          label={m.exercise_equipment()}
          control={(id) => (
            <select id={id} name="equipment" className={selectControl} defaultValue={exercise?.equipment ?? 'barbell'}>
              {keysOf(equipmentName).map((e) => optional(e, equipmentName[e]()))}
            </select>
          )}
        />
        <Field
          label={m.exercise_mechanic()}
          control={(id) => (
            <select id={id} name="mechanic" className={selectControl} defaultValue={exercise?.mechanic ?? ''}>
              {optional('', m.exercise_unset())}
              {keysOf(mechanicName).map((v) => optional(v, mechanicName[v]()))}
            </select>
          )}
        />
        <Field
          label={m.exercise_force()}
          control={(id) => (
            <select id={id} name="force" className={selectControl} defaultValue={exercise?.force ?? ''}>
              {optional('', m.exercise_unset())}
              {keysOf(forceName).map((v) => optional(v, forceName[v]()))}
            </select>
          )}
        />
      </div>
      <MuscleChecks
        name="primaryMuscles"
        legend={m.exercise_primary_muscles()}
        checked={exercise?.primaryMuscles ?? []}
      />
      <MuscleChecks
        name="secondaryMuscles"
        legend={m.exercise_secondary_muscles()}
        checked={exercise?.secondaryMuscles ?? []}
      />
      {state === 'failed' && (
        <p role="alert" className="text-danger">
          {m.strength_save_error()}
        </p>
      )}
      {state === 'invalid' && (
        <p role="alert" className="text-danger">
          {m.exercise_invalid()}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
          {m.strength_save()}
        </button>
        <button type="button" className={secondaryButton} disabled={state === 'pending'} onClick={onCancel}>
          {m.strength_cancel()}
        </button>
      </div>
    </form>
  );
}
