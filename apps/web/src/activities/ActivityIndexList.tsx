import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formatFullStart } from './format';
import { activityIndexQuery } from './queries';
import { box, LoadError, useAccountGuard } from './ui';

/**
 * The activities without the health-data consent: only when each one started and whether it has a public share link
 * (`GET /v1/activities/index`), each linking to its page, which still offers revoking the link and deleting the
 * activity (02-architecture: deletion stays available).
 */
export function ActivityIndexList({ userId, timeZone }: Readonly<{ userId: string; timeZone: string }>) {
  const query = useInfiniteQuery(activityIndexQuery(userId));
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages);
  const items = pages.flatMap((page) => (typeof page === 'object' && page !== null ? page.items : []));
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.endurance_loading()}</p>;
  return (
    <section aria-labelledby="activity-index-title" className="flex flex-col gap-2">
      <h2 id="activity-index-title" className="text-lead">
        {m.endurance_index_title()}
      </h2>
      {items.length === 0 ? (
        <p className={`${box} p-4 text-muted`}>{m.endurance_index_empty()}</p>
      ) : (
        <ul className={`${box} divide-y divide-border`}>
          {items.map((activity) => (
            <li key={activity.id}>
              <Link
                to="/endurance/$activityId"
                params={{ activityId: activity.id }}
                className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 px-4 py-2 hover:bg-surface-muted"
              >
                <span>{formatFullStart(activity.startedAt, getLocale(), timeZone)}</span>
                {activity.shared && (
                  <span className="rounded-full bg-surface-muted px-2 py-0.5 text-caption font-semibold">
                    {m.endurance_index_shared()}
                  </span>
                )}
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
          {m.endurance_more()}
        </button>
      )}
    </section>
  );
}
