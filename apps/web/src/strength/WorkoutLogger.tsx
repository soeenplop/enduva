import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { formatClock } from '../activities/format';
import { box } from '../activities/ui';
import { card, controlClass, Field, primaryButton, secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { setKindName } from './labels';
import { exerciseQuery, leaveOnSessionError, settle } from './queries';
import { AddExercise } from './RoutineEditor';
import { dangerButton } from './ui';
import {
  addExercise,
  addSet,
  type LogExercise,
  type LogWorkout,
  prepareWorkoutFinish,
  removeExercise,
  removeSet,
  restAfter,
  updateSet,
  uploadWorkout,
} from './workout-log';
import { pushWorkout } from './workouts.functions';

const small = `${controlClass} w-24`;

type Status = 'idle' | 'pending' | 'invalid' | 'consent' | 'failed';

/** The current time, refreshed every second and when the rest timer changes. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return [now, setNow] as const;
}

/** Disables every control inside while `locked`, without a box of its own. */
const Lock = ({ locked, children }: Readonly<{ locked: boolean; children: ReactNode }>) => (
  <fieldset disabled={locked} className="contents">
    {children}
  </fieldset>
);

/**
 * The workout in progress (task 2.5): its exercises and sets, a rest timer that starts when a set is checked off, and
 * finishing (sync pushes, then the workout's page) or discarding. Every change goes to `onChange`, which keeps it in
 * the browser until then.
 */
export function WorkoutLogger({
  userId,
  workout,
  onChange,
}: Readonly<{ userId: string; workout: LogWorkout; onChange: (workout: LogWorkout | null) => void }>) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [now, setNow] = useNow();
  const [restEnds, setRestEnds] = useState<number | null>(null);
  const [status, setStatus] = useState<Status>(workout.finish === undefined ? 'idle' : 'failed');
  const [discarding, setDiscarding] = useState(false);
  const rest = restEnds === null ? 0 : Math.ceil((restEnds - now) / 1000);
  // A retry replays the saved snapshot because applied creates ignore payload changes for the same mutation id.
  const locked = workout.finish !== undefined || status === 'pending';

  /** Moves the rest's end, refreshing the clock so the countdown starts from the new value. */
  function restUntil(change: (ends: number | null) => number | null, at = Date.now()) {
    setNow(at);
    setRestEnds(change);
  }

  function toggle(exercise: LogExercise, setId: string, done: boolean) {
    const at = Date.now();
    onChange(updateSet(workout, exercise.id, setId, { completedAt: done ? new Date(at).toISOString() : null }));
    restUntil(() => (done ? at + restAfter(exercise) * 1000 : null), at);
  }

  async function finish() {
    const prepared = prepareWorkoutFinish(workout, new Date());
    if (prepared === null) return setStatus('invalid');
    if (workout.finish === undefined) onChange(prepared.workout);
    setStatus('pending');
    const result = await uploadWorkout(prepared.batches, (mutations) =>
      settle(pushWorkout({ data: { userId, mutations } })),
    );
    if (!result.ok) {
      if (leaveOnSessionError(result.error, '/strength/log')) return;
      return setStatus(result.error === 'consent_required' ? 'consent' : 'failed');
    }
    onChange(null);
    await queryClient.invalidateQueries({ queryKey: ['workouts', userId] });
    await navigate({ to: '/strength/workouts/$workoutId', params: { workoutId: workout.id }, replace: true });
  }

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={m.log_status()} className={`${card} flex flex-wrap items-end gap-4`}>
        <div className="min-w-48 flex-1">
          <Lock locked={locked}>
            <Field
              label={m.log_workout_title()}
              value={workout.title}
              maxLength={200}
              onChange={(event) => onChange({ ...workout, title: event.currentTarget.value })}
            />
          </Lock>
        </div>
        <p className="text-small text-muted">
          {m.log_elapsed({ time: formatClock(Math.max(0, (now - Date.parse(workout.startedAt)) / 1000)) })}
        </p>
      </section>

      {rest > 0 && (
        <section
          aria-label={m.log_rest_title()}
          className={`${box} sticky top-2 z-10 flex flex-wrap items-center gap-3 border-secondary p-4`}
        >
          <p role="timer" className="flex-1 text-lead font-bold">
            {m.log_rest({ time: formatClock(rest) })}
          </p>
          <button type="button" className={secondaryButton} onClick={() => restUntil((e) => (e ?? 0) - 15_000)}>
            {m.log_rest_less()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => restUntil((e) => (e ?? 0) + 15_000)}>
            {m.log_rest_more()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => setRestEnds(null)}>
            {m.log_rest_skip()}
          </button>
        </section>
      )}

      <Lock locked={locked}>
        {workout.exercises.map((exercise) => (
          <ExerciseLog
            key={exercise.id}
            userId={userId}
            exercise={exercise}
            onAddSet={() => onChange(addSet(workout, exercise.id))}
            onRemove={() => onChange(removeExercise(workout, exercise.id))}
            onRemoveSet={(setId) => onChange(removeSet(workout, exercise.id, setId))}
            onEditSet={(setId, change) => onChange(updateSet(workout, exercise.id, setId, change))}
            onToggleSet={(setId, done) => toggle(exercise, setId, done)}
          />
        ))}

        <AddExercise userId={userId} onAdd={(exerciseId) => onChange(addExercise(workout, exerciseId))} />
      </Lock>

      <section aria-label={m.log_finish()} className={`${card} flex flex-wrap items-center gap-3`}>
        {status !== 'idle' && status !== 'pending' && (
          <p role="alert" className="w-full text-danger">
            {{ invalid: m.log_invalid, consent: m.log_consent_required, failed: m.log_failed }[status]()}
          </p>
        )}
        <button type="button" className={primaryButton} disabled={status === 'pending'} onClick={() => void finish()}>
          {status === 'pending' ? m.log_saving() : m.log_finish()}
        </button>
        <span className="flex-1" />
        <Lock locked={status === 'pending'}>
          {discarding ? (
            <>
              <button type="button" className={dangerButton} onClick={() => onChange(null)}>
                {m.log_discard_confirm()}
              </button>
              <button type="button" className={secondaryButton} onClick={() => setDiscarding(false)}>
                {m.strength_cancel()}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={secondaryButton}
              disabled={status === 'pending'}
              onClick={() => setDiscarding(true)}
            >
              {m.log_discard()}
            </button>
          )}
        </Lock>
      </section>
    </div>
  );
}

function ExerciseLog({
  userId,
  exercise,
  onAddSet,
  onRemove,
  onRemoveSet,
  onEditSet,
  onToggleSet,
}: Readonly<{
  userId: string;
  exercise: LogExercise;
  onAddSet: () => void;
  onRemove: () => void;
  onRemoveSet: (setId: string) => void;
  onEditSet: (setId: string, change: { weightKg?: string; reps?: string }) => void;
  onToggleSet: (setId: string, done: boolean) => void;
}>) {
  const detail = useQuery(exerciseQuery(userId, getLocale(), exercise.exerciseId)).data;
  const name = typeof detail === 'object' && detail !== null ? detail.name : m.routine_exercise_unknown();
  return (
    <section
      aria-label={name}
      className={`${card} flex flex-col gap-3 ${exercise.supersetGroup !== null ? 'border-l-4 border-l-secondary' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lead font-bold">{name}</h2>
        <button type="button" className={secondaryButton} onClick={onRemove}>
          {m.routine_remove_exercise()}
        </button>
      </div>
      {exercise.notes !== null && <p className="text-small text-muted">{exercise.notes}</p>}
      <table className="w-full text-small">
        <caption className="sr-only">{m.log_sets_of({ name })}</caption>
        <thead>
          <tr className="text-left text-muted">
            <th className="w-10 font-semibold">{m.routine_set()}</th>
            <th className="font-semibold max-sm:sr-only">{m.routine_set_kind()}</th>
            <th className="font-semibold">{m.routine_weight()}</th>
            <th className="font-semibold">{m.routine_reps()}</th>
            <th className="font-semibold">{m.workout_done()}</th>
            <th>
              <span className="sr-only">{m.routine_remove_set()}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {exercise.sets.map((set, index) => {
            const number = String(index + 1);
            return (
              <tr key={set.id} className={set.completedAt === null ? '' : 'bg-surface-muted'}>
                <td>{number}</td>
                <td className="max-sm:sr-only">{setKindName[set.kind]()}</td>
                <td className="py-1">
                  <input
                    className={small}
                    inputMode="decimal"
                    aria-label={m.log_set_weight({ number })}
                    value={set.weightKg}
                    onChange={(event) => onEditSet(set.id, { weightKg: event.currentTarget.value })}
                  />
                </td>
                <td className="py-1">
                  <input
                    className={small}
                    inputMode="numeric"
                    aria-label={m.log_set_reps({ number })}
                    value={set.reps}
                    onChange={(event) => onEditSet(set.id, { reps: event.currentTarget.value })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    className="size-6 accent-primary"
                    aria-label={m.log_set_done({ number })}
                    checked={set.completedAt !== null}
                    onChange={(event) => onToggleSet(set.id, event.currentTarget.checked)}
                  />
                </td>
                <td className="text-right">
                  <button
                    type="button"
                    className="min-h-11 px-2 text-muted underline"
                    aria-label={m.log_remove_set({ number })}
                    onClick={() => onRemoveSet(set.id)}
                  >
                    {m.routine_remove_exercise()}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className={`${secondaryButton} self-start`} onClick={onAddSet}>
        {m.routine_add_set()}
      </button>
    </section>
  );
}
