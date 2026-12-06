import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { HealthConsentNotice } from '../strength/HealthConsentNotice';
import { routineOverviewQuery } from '../strength/queries';
import { StrengthTabs } from '../strength/StrengthTabs';
import { type LogWorkout, loadWorkout, startWorkout, storeWorkout } from '../strength/workout-log';
import { WorkoutLogger } from '../strength/WorkoutLogger';

export const Route = createFileRoute('/strength/log')({
  head: () => ({ meta: [{ title: `${m.log_title()} · ${m.meta_title()}` }] }),
  component: LogPage,
});

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Logging a workout in the browser (task 2.5): start one empty or from a routine, or continue the one in progress.
 * It is kept in this browser until it is finished, so a reload or a closed tab doesn't lose it.
 */
function LogPage() {
  const { userId } = Route.useRouteContext();
  // The browser's storage doesn't exist in the server render: undefined until hydrated, then the stored workout until
  // the first change.
  const hydrated = useHydrated();
  const [changed, setChanged] = useState<LogWorkout | null | undefined>(undefined);
  const workout = changed !== undefined ? changed : hydrated ? loadWorkout(userId) : undefined;
  const change = (next: LogWorkout | null) => {
    setChanged(next);
    storeWorkout(userId, next);
  };
  return (
    <>
      <PageHeader id="log-title" title={m.log_title()} subtitle={m.log_subtitle()} />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <StrengthTabs />
        <HealthConsentNotice userId={userId} />
        {workout === undefined ? (
          <p className="text-muted">{m.strength_loading()}</p>
        ) : workout === null ? (
          <StartWorkout userId={userId} onStart={change} />
        ) : (
          <WorkoutLogger userId={userId} workout={workout} onChange={change} />
        )}
      </div>
    </>
  );
}

function StartWorkout({ userId, onStart }: Readonly<{ userId: string; onStart: (workout: LogWorkout) => void }>) {
  const overview = useQuery(routineOverviewQuery(userId));
  useAccountGuard([overview.data], '/strength/log');
  const routines = typeof overview.data === 'object' && overview.data !== null ? overview.data.routines : null;
  return (
    <>
      <section className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <p className="text-muted">{m.log_start_hint()}</p>
        <button
          type="button"
          className={primaryButton}
          onClick={() => onStart(startWorkout(m.workout_title(), new Date(), timeZone()))}
        >
          {m.log_start_empty()}
        </button>
      </section>
      <section aria-labelledby="log-routines-title" className="flex flex-col gap-2">
        <h2 id="log-routines-title" className="text-lead font-bold">
          {m.log_from_routine()}
        </h2>
        {overview.isError && <LoadError onRetry={() => void overview.refetch()} />}
        {overview.isPending && <p className="text-muted">{m.strength_loading()}</p>}
        {routines !== null &&
          (routines.length === 0 ? (
            <p className={`${box} p-4 text-muted`}>{m.log_no_routines()}</p>
          ) : (
            <ul className={`${box} divide-y divide-border`}>
              {routines.map((routine) => (
                <li key={routine.id} className="flex min-h-14 items-center justify-between gap-4 px-4 py-2">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold">{routine.name}</span>
                    <span className="text-small text-muted">
                      {m.routines_exercise_count({ count: String(routine.exercises.length) })}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={secondaryButton}
                    aria-label={m.log_start_named({ name: routine.name })}
                    onClick={() =>
                      onStart(startWorkout(routine.name, new Date(), timeZone(), { id: routine.id, data: routine }))
                    }
                  >
                    {m.log_start()}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </section>
    </>
  );
}
