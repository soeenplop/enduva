import type { Workout, WorkoutExercise } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { AnalysisCard } from '../activities/AnalysisCard';
import { requestWorkoutAnalysis } from '../activities/analysis.functions';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, secondaryButton } from '../components/form';
import { ConsentRequired } from '../consent/ConsentRequired';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { HealthConsentNotice } from '../strength/HealthConsentNotice';
import { setKindName } from '../strength/labels';
import { exerciseQuery, leaveOnSessionError, settle, workoutAnalysisQuery, workoutQuery } from '../strength/queries';
import { dangerButton } from '../strength/ui';
import {
  formatKg,
  formatWorkoutStart,
  summarizeExercise,
  workoutDuration,
  workoutVolumeKg,
} from '../strength/workout-summary';
import { removeWorkout } from '../strength/workouts.functions';

export const Route = createFileRoute('/strength/workouts/$workoutId')({
  head: () => ({ meta: [{ title: `${m.workout_title()} · ${m.meta_title()}` }] }),
  component: WorkoutPage,
});

/**
 * One workout: its exercises with every set, volume and estimated 1RM per exercise, the total volume, and the AI
 * analysis (#520).
 */
function WorkoutPage() {
  const { userId } = Route.useRouteContext();
  const { workoutId } = Route.useParams();
  const query = useQuery(workoutQuery(userId, workoutId));
  useAccountGuard([query.data], `/strength/workouts/${workoutId}`);
  const back = (
    <Link to="/strength/workouts" className={`${secondaryButton} min-h-11 gap-2`}>
      <Icon name="arrowBack" size={18} />
      {m.workouts_back()}
    </Link>
  );
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.strength_loading()}</p>;
  const workout = query.data;
  // Hidden without the health-data consent, but deleting it still works (02-architecture: deletion stays available).
  if (workout === 'consent_required')
    return (
      <>
        <PageHeader id="workout-title" title={m.workout_title()} actions={back} />
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
          <ConsentRequired text={m.workout_consent_hidden()} />
          <DeleteWorkout userId={userId} workoutId={workoutId} />
        </div>
      </>
    );
  if (typeof workout !== 'object' || workout === null)
    return (
      <>
        <PageHeader id="workout-title" title={m.workout_not_found()} actions={back} />
        <p className={`${box} mx-auto w-full max-w-4xl p-4 text-muted`}>{m.workout_not_found_body()}</p>
      </>
    );
  const locale = getLocale();
  const stats: [string, string][] = [
    [m.workout_duration(), workoutDuration(workout)],
    [m.workout_exercises(), String(workout.exercises.length)],
    [m.workout_volume(), formatKg(workoutVolumeKg(workout.exercises), locale)],
  ];
  return (
    <>
      <PageHeader
        id="workout-title"
        title={workout.title}
        subtitle={formatWorkoutStart(workout.startedAt, locale, workout.timeZone)}
        actions={back}
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <HealthConsentNotice userId={userId} />
        <dl className={`${card} grid grid-cols-3 gap-4`}>
          {stats.map(([term, value]) => (
            <div key={term} className="flex flex-col">
              <dt className="text-small font-semibold text-muted">{term}</dt>
              <dd className="text-lead font-bold">{value}</dd>
            </div>
          ))}
        </dl>
        {workout.notes !== null && <p className={`${box} p-4 whitespace-pre-line`}>{workout.notes}</p>}
        <AnalysisCard
          query={workoutAnalysisQuery(userId, workout.id)}
          request={() => requestWorkoutAnalysis({ data: { userId, workoutId: workout.id } })}
          path={`/strength/workouts/${workout.id}`}
        />
        {workout.exercises.map((exercise, index) => (
          <ExerciseCard key={exercise.id} userId={userId} exercise={exercise} superset={supersetOf(workout, index)} />
        ))}
        <DeleteWorkout userId={userId} workoutId={workout.id} />
      </div>
    </>
  );
}

/** Whether the exercise shares its superset group with a neighbour. */
function supersetOf(workout: Workout, index: number) {
  const group = workout.exercises[index]?.supersetGroup ?? null;
  if (group === null) return false;
  return [index - 1, index + 1].some((i) => workout.exercises[i]?.supersetGroup === group);
}

function ExerciseCard({
  userId,
  exercise,
  superset,
}: Readonly<{ userId: string; exercise: WorkoutExercise; superset: boolean }>) {
  const locale = getLocale();
  const detail = useQuery(exerciseQuery(userId, locale, exercise.exerciseId)).data;
  const name = typeof detail === 'object' && detail !== null ? detail.name : m.routine_exercise_unknown();
  const summary = summarizeExercise(exercise);
  const number = (value: number | null, unit = '') => (value === null ? '—' : `${value.toLocaleString(locale)}${unit}`);
  return (
    <section
      aria-label={name}
      className={`${card} flex flex-col gap-3 ${superset ? 'border-l-4 border-l-secondary' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lead font-bold">{name}</h2>
        {superset && (
          <span className="text-caption font-semibold text-secondary uppercase">{m.routine_superset()}</span>
        )}
      </div>
      <table className="w-full text-small">
        <thead>
          <tr className="text-left text-muted">
            <th className="w-10 font-semibold">{m.routine_set()}</th>
            <th className="font-semibold">{m.routine_set_kind()}</th>
            <th className="font-semibold">{m.routine_weight()}</th>
            <th className="font-semibold">{m.routine_reps()}</th>
            <th className="font-semibold">{m.workout_rpe()}</th>
            <th className="font-semibold">{m.workout_done()}</th>
          </tr>
        </thead>
        <tbody>
          {exercise.sets.map((set, index) => (
            <tr key={set.id}>
              <td>{index + 1}</td>
              <td>{setKindName[set.kind]()}</td>
              <td>{number(set.weightKg)}</td>
              <td>{number(set.reps)}</td>
              <td>{number(set.rpe)}</td>
              <td>{set.completedAt === null ? m.workout_not_done() : m.workout_set_done()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-small text-muted">
        {m.workout_exercise_summary({
          volume: formatKg(summary.volumeKg, locale),
          oneRepMax: summary.bestOneRepMaxKg === null ? '—' : formatKg(summary.bestOneRepMaxKg, locale),
        })}
      </p>
    </section>
  );
}

/** Two-step delete; works without the health-data consent (erasure always stays possible). */
function DeleteWorkout({ userId, workoutId }: Readonly<{ userId: string; workoutId: string }>) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');
  async function confirm() {
    setStep('pending');
    const result = await settle(removeWorkout({ data: { userId, id: workoutId } }));
    if (!result.ok && leaveOnSessionError(result.error, `/strength/workouts/${workoutId}`)) return;
    if (!result.ok && result.error !== 'not_found') return setStep('failed');
    queryClient.removeQueries({ queryKey: ['workouts', userId] });
    await navigate({ to: '/strength/workouts' });
  }
  return (
    <section
      aria-label={m.workout_delete_title()}
      className={`${box} flex flex-wrap items-center gap-3 border-danger p-4`}
    >
      <h2 className="flex-1 text-lead text-danger">{m.workout_delete_title()}</h2>
      {step === 'idle' ? (
        <button type="button" className={dangerButton} onClick={() => setStep('confirm')}>
          {m.strength_delete()}
        </button>
      ) : (
        <>
          {step === 'failed' && (
            <p role="alert" className="w-full text-danger">
              {m.strength_save_error()}
            </p>
          )}
          <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
            {m.strength_delete_confirm()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => setStep('idle')}>
            {m.strength_cancel()}
          </button>
        </>
      )}
    </section>
  );
}
