import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { profileQuery } from '../profile/queries';
import { workoutIndexQuery } from './queries';
import { formatWorkoutStart } from './workout-summary';

/**
 * The workout history without the health-data consent: only when each workout started (`GET /v1/workouts/index`), each
 * linking to its page, which still offers deleting it (02-architecture: deletion stays available).
 */
export function WorkoutIndexList({ userId }: Readonly<{ userId: string }>) {
  const query = useInfiniteQuery(workoutIndexQuery(userId));
  // The index has no time zone per workout: their times show in the profile's zone.
  const timeZone = useQuery(profileQuery).data?.me.timeZone ?? 'UTC';
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages, '/strength/workouts');
  const items = pages.flatMap((page) => (typeof page === 'object' && page !== null ? page.items : []));
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.strength_loading()}</p>;
  return (
    <section aria-label={m.workouts_index_label()} className="flex flex-col gap-2">
      {items.length === 0 ? (
        <p className={`${box} p-4 text-muted`}>{m.workouts_empty()}</p>
      ) : (
        <ul className={`${box} divide-y divide-border`}>
          {items.map((workout) => (
            <li key={workout.id}>
              <Link
                to="/strength/workouts/$workoutId"
                params={{ workoutId: workout.id }}
                className="flex min-h-14 items-center px-4 py-2 hover:bg-surface-muted"
              >
                {formatWorkoutStart(workout.startedAt, getLocale(), timeZone)}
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
  );
}
