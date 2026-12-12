import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { primaryButton, secondaryButton } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { HealthConsentNotice } from '../strength/HealthConsentNotice';
import { workoutPagesQuery } from '../strength/queries';
import { StrengthTabs } from '../strength/StrengthTabs';
import { WorkoutIndexList } from '../strength/WorkoutIndexList';
import { formatWorkoutStart, workoutDuration } from '../strength/workout-summary';

export const Route = createFileRoute('/strength/workouts/')({
  head: () => ({ meta: [{ title: `${m.workouts_title()} · ${m.meta_title()}` }] }),
  component: WorkoutsPage,
});

/** The strength workout history (task 2.4e), newest first, as logged on the iPhone, the Watch or the web. */
function WorkoutsPage() {
  const { userId } = Route.useRouteContext();
  const query = useInfiniteQuery(workoutPagesQuery(userId));
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages, '/strength/workouts');
  const items = pages.flatMap((page) => (typeof page === 'object' && page !== null ? page.items : []));
  // Without the health-data consent the history is hidden; the index still lists each workout to delete.
  const withdrawn = pages[0] === 'consent_required';
  return (
    <>
      <PageHeader
        id="workouts-title"
        title={m.workouts_title()}
        subtitle={m.workouts_subtitle()}
        actions={
          <Link to="/strength/log" className={primaryButton}>
            {m.log_title()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <StrengthTabs />
        <HealthConsentNotice userId={userId} />
        {withdrawn && <WorkoutIndexList userId={userId} />}
        {query.isError && <LoadError onRetry={() => void query.refetch()} />}
        {query.isPending && <p className="text-muted">{m.strength_loading()}</p>}
        {query.isSuccess && !withdrawn && (
          <section aria-label={m.workouts_list_label()} className="flex flex-col gap-2">
            {items.length === 0 ? (
              <p className={`${box} p-4 text-muted`}>{m.workouts_empty()}</p>
            ) : (
              <ul className={`${box} divide-y divide-border`}>
                {items.map((workout) => (
                  <li key={workout.id}>
                    <Link
                      to="/strength/workouts/$workoutId"
                      params={{ workoutId: workout.id }}
                      className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 px-4 py-2 hover:bg-surface-muted"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-semibold">{workout.title}</span>
                        <span className="text-small text-muted">
                          {formatWorkoutStart(workout.startedAt, getLocale(), workout.timeZone)}
                        </span>
                      </span>
                      <span className="text-small text-muted">
                        {m.workouts_counts({
                          exercises: String(workout.exerciseCount),
                          sets: String(workout.setCount),
                          duration: workoutDuration(workout),
                        })}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {query.hasNextPage && (
              <button
                type="button"
                className={`${secondaryButton} self-center`}
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {m.strength_more()}
              </button>
            )}
          </section>
        )}
      </div>
    </>
  );
}
