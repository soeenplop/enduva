import type { Exercise } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { ExerciseForm } from '../strength/ExerciseForm';
import { ExerciseProgressSection } from '../strength/ExerciseProgress';
import { deleteCustomExercise } from '../strength/exercises.functions';
import { equipmentName, exerciseTypeName, forceName, mechanicName, muscleName } from '../strength/labels';
import { exerciseQuery, leaveOnSessionError, settle } from '../strength/queries';
import { CustomBadge, dangerButton } from '../strength/ui';

export const Route = createFileRoute('/strength/exercises/$exerciseId')({
  head: () => ({ meta: [{ title: `${m.exercise_detail_title()} · ${m.meta_title()}` }] }),
  component: ExercisePage,
});

/** One exercise: how it is logged, muscles, aliases and instructions; the user's own can be edited and deleted. */
function ExercisePage() {
  const { userId } = Route.useRouteContext();
  const { exerciseId } = Route.useParams();
  const query = useQuery(exerciseQuery(userId, getLocale(), exerciseId));
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();
  useAccountGuard([query.data], `/strength/exercises/${exerciseId}`);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.strength_loading()}</p>;
  const exercise = query.data;
  const back = (
    <Link to="/strength/exercises" className={`${secondaryButton} min-h-11 gap-2`}>
      <Icon name="arrowBack" size={18} />
      {m.exercises_back()}
    </Link>
  );
  if (exercise === 'not_found' || exercise === null || exercise === 'account_changed')
    return (
      <>
        <PageHeader id="exercise-title" title={m.exercise_not_found()} actions={back} />
        <p className={`${box} p-4 text-muted`}>{m.exercise_not_found_body()}</p>
      </>
    );
  return (
    <>
      <PageHeader
        id="exercise-title"
        title={exercise.name}
        subtitle={exerciseTypeName[exercise.type]()}
        actions={
          <>
            {exercise.custom && !editing && (
              <button type="button" className={`${secondaryButton} min-h-11 gap-2`} onClick={() => setEditing(true)}>
                <Icon name="edit" size={18} />
                {m.exercise_edit()}
              </button>
            )}
            {back}
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {editing ? (
          <ExerciseForm
            userId={userId}
            locale={exercise.locale}
            exercise={exercise}
            onCancel={() => setEditing(false)}
            onSaved={(saved) => {
              queryClient.setQueryData(exerciseQuery(userId, getLocale(), exerciseId).queryKey, saved);
              setEditing(false);
            }}
          />
        ) : (
          <>
            <ExerciseProgressSection userId={userId} exerciseId={exerciseId} />
            <Facts exercise={exercise} />
          </>
        )}
        {exercise.custom && <DeleteExercise userId={userId} exerciseId={exerciseId} />}
      </div>
    </>
  );
}

function Facts({ exercise }: Readonly<{ exercise: Exercise }>) {
  const muscles = (list: readonly Exercise['primaryMuscles'][number][]) =>
    list.length === 0 ? '—' : list.map((muscle) => muscleName[muscle]()).join(', ');
  const rows: [string, string][] = [
    [m.exercise_equipment(), equipmentName[exercise.equipment]()],
    [m.exercise_primary_muscles(), muscles(exercise.primaryMuscles)],
    [m.exercise_secondary_muscles(), muscles(exercise.secondaryMuscles)],
    [m.exercise_mechanic(), exercise.mechanic === null ? '—' : mechanicName[exercise.mechanic]()],
    [m.exercise_force(), exercise.force === null ? '—' : forceName[exercise.force]()],
  ];
  return (
    <>
      <section aria-labelledby="exercise-facts-title" className={`${card} flex flex-col gap-3`}>
        <div className="flex items-center justify-between gap-4">
          <h2 id="exercise-facts-title" className="text-lead font-bold">
            {m.exercise_facts()}
          </h2>
          {exercise.custom && <CustomBadge />}
        </div>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-small font-semibold text-muted">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {exercise.aliases.length > 0 && (
          <p className="text-small text-muted">{m.exercise_aliases({ aliases: exercise.aliases.join(', ') })}</p>
        )}
      </section>
      {exercise.instructions.length > 0 && (
        <section aria-labelledby="exercise-instructions-title" className={`${card} flex flex-col gap-3`}>
          <h2 id="exercise-instructions-title" className="text-lead font-bold">
            {m.exercise_instructions()}
          </h2>
          <ol className="flex list-decimal flex-col gap-2 pl-6">
            {exercise.instructions.map((step, index) => (
              // Steps are plain text in a fixed order.
              // oxlint-disable-next-line react/no-array-index-key
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

/** Two-step delete of the user's own exercise; routines and workouts that use it keep their entries. */
function DeleteExercise({ userId, exerciseId }: Readonly<{ userId: string; exerciseId: string }>) {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');
  async function confirm() {
    setStep('pending');
    const result = await settle(deleteCustomExercise({ data: { userId, id: exerciseId } }));
    if (!result.ok && leaveOnSessionError(result.error, `/strength/exercises/${exerciseId}`)) return;
    if (!result.ok && result.error !== 'not_found') return setStep('failed');
    queryClient.removeQueries({ queryKey: ['exercises', userId] });
    await navigate({ to: '/strength/exercises' });
  }
  return (
    <section aria-labelledby="exercise-delete-title" className={`${box} flex flex-col gap-3 border-danger p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="exercise-delete-title" className="text-lead text-danger">
            {m.exercise_delete_title()}
          </h2>
          <p className="text-small text-muted">{m.exercise_delete_text()}</p>
        </div>
        {step === 'idle' && (
          <button type="button" className={dangerButton} disabled={!hydrated} onClick={() => setStep('confirm')}>
            {m.strength_delete()}
          </button>
        )}
      </div>
      {step !== 'idle' && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
          {step === 'failed' && (
            <p role="alert" className="w-full text-danger">
              {m.strength_save_error()}
            </p>
          )}
          <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
            {m.strength_delete_confirm()}
          </button>
          <button
            type="button"
            className={secondaryButton}
            disabled={step === 'pending'}
            onClick={() => setStep('idle')}
          >
            {m.strength_cancel()}
          </button>
        </div>
      )}
    </section>
  );
}
