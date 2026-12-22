import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { primaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  formatClock,
  formatDistance,
  formatElevation,
  formatPace,
  formatSpeed,
  formatStart,
  showsSpeed,
} from './format';
import type { ActivityRow } from './model';
import { RouteThumbnail } from './RouteThumbnail';
import { activityPagesQuery } from './queries';
import { type EnduranceSearch, listFilters } from './search';
import { activityTypeName, box, LoadError, sourceName, useAccountGuard } from './ui';

const columns = 'xl:grid xl:grid-cols-12 xl:items-center xl:gap-4';
const metric = 'font-headline font-bold tabular-nums';
const sub = 'text-small text-muted tabular-nums';

/** A value the activity doesn't have: a dash, "no data" for screen readers. */
function Missing() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{m.today_no_data()}</span>
    </>
  );
}

function Item({ userId, activity, timeZone }: Readonly<{ userId: string; activity: ActivityRow; timeZone: string }>) {
  const locale = getLocale();
  const { sport, distanceM, avgHeartRate, elevationGainM, rpe, pace, avgSpeedMps } = activity;
  const titleId = `activity-${activity.id}`;
  // Rides and other sports show their speed: the stored average, or distance over moving (else elapsed) time.
  const speed = avgSpeedMps ?? (distanceM === null ? null : distanceM / (activity.movingTimeS ?? activity.durationS));
  const paceText =
    pace !== null
      ? formatPace(pace)
      : showsSpeed(sport) && speed !== null && Number.isFinite(speed)
        ? formatSpeed(speed, locale)
        : null;
  const effort = [
    elevationGainM === null ? null : `+${formatElevation(elevationGainM, locale)}`,
    rpe === null ? null : m.endurance_rpe({ rpe: String(rpe) }),
  ].filter((part) => part !== null);
  return (
    <li>
      <article aria-labelledby={titleId} className={`${columns} grid gap-2 px-4 py-4 sm:px-6`}>
        <div className="flex min-w-0 items-center gap-4 xl:col-span-6">
          <RouteThumbnail userId={userId} activity={activity} />
          <div className="flex min-w-0 flex-col">
            <h3 id={titleId} className="text-lead break-words">
              <Link
                to="/endurance/$activityId"
                params={{ activityId: activity.id }}
                className="hover:text-primary hover:underline"
              >
                {activity.title ?? activityTypeName(sport, activity.subType)}
              </Link>
            </h3>
            <p className="text-small text-muted">
              <time dateTime={activity.startedAt}>{formatStart(activity.startedAt, locale, timeZone)}</time>
              {' · '}
              {activity.device ?? sourceName[activity.source]()}
            </p>
          </div>
        </div>
        <dl className="grid grid-cols-3 gap-4 xl:col-span-6 md:grid-cols-6">
          <div className="md:col-span-2">
            <dt className="sr-only">{m.endurance_col_distance()}</dt>
            <dd className={`${metric} text-lead`}>
              {distanceM === null ? <Missing /> : formatDistance(distanceM, locale, sport)}
            </dd>
          </div>
          <div className="flex flex-col md:col-span-2">
            <dt className="sr-only">{m.endurance_col_duration()}</dt>
            <dd className={metric}>{formatClock(activity.durationS)}</dd>
            {paceText !== null && <dd className={sub}>{paceText}</dd>}
          </div>
          <div className="flex flex-col md:col-span-2">
            <dt className="sr-only">{m.endurance_col_heart()}</dt>
            <dd className={metric}>{avgHeartRate === null ? <Missing /> : `${Math.round(avgHeartRate)} bpm`}</dd>
            {effort.length > 0 && <dd className={sub}>{effort.join(' · ')}</dd>}
          </div>
        </dl>
      </article>
    </li>
  );
}

function Skeleton() {
  return (
    <ul aria-hidden="true" className="divide-y divide-border">
      {[0, 1, 2].map((row) => (
        <li key={row} className="flex items-center gap-4 px-4 py-4 sm:px-6">
          <span className="size-10 rounded-md bg-surface-strong" />
          <span className="h-4 w-1/3 rounded-sm bg-surface-strong" />
        </li>
      ))}
    </ul>
  );
}

/** The design's empty state with the link to file upload (task 1.4b). */
function Empty() {
  return (
    <section
      aria-labelledby="endurance-empty"
      className={`${box} flex flex-col items-center gap-4 p-6 text-center lg:p-8`}
    >
      <span className="inline-flex size-12 items-center justify-center rounded-pill bg-surface-muted text-primary">
        <Icon name="directionsRun" size={24} />
      </span>
      <h2 id="endurance-empty" className="text-lead">
        {m.endurance_empty_title()}
      </h2>
      <p className="max-w-md text-body-md text-pretty text-muted">{m.endurance_empty_text()}</p>
      <Link to="/endurance/upload" className={`${primaryButton} min-h-11 gap-2`}>
        <Icon name="uploadFile" size={18} />
        {m.endurance_upload()}
      </Link>
    </section>
  );
}

/** The activity list, newest first, a page at a time ("Load more"). */
export function ActivityList({
  userId,
  timeZone,
  search,
}: Readonly<{ userId: string; timeZone: string; search: EnduranceSearch }>) {
  const query = useInfiniteQuery(activityPagesQuery(userId, listFilters(search, timeZone)));
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages);
  const items = pages.flatMap((page) => (page !== null && page !== 'account_changed' ? page.items : []));
  if (query.isError && items.length === 0) return <LoadError onRetry={() => void query.refetch()} />;
  const filtered = search.sport !== undefined || search.from !== undefined || search.to !== undefined;
  if (query.isSuccess && items.length === 0) {
    if (!filtered) return <Empty />;
    return (
      <p role="status" className={`${box} flex flex-wrap items-center justify-between gap-4 p-4`}>
        {m.endurance_no_match()}
        <Link to="/endurance" className="font-semibold text-primary underline">
          {m.endurance_reset()}
        </Link>
      </p>
    );
  }
  return (
    <section aria-labelledby="activities-title" aria-busy={query.isPending} className="flex flex-col gap-4">
      <h2 id="activities-title" className="sr-only">
        {m.endurance_list_label()}
      </h2>
      <div className={`${box} overflow-hidden`}>
        <div
          aria-hidden="true"
          className={`${columns} hidden border-b border-border bg-surface-muted px-6 py-2 text-caption font-semibold text-muted`}
        >
          <span className="col-span-6">{m.endurance_col_activity()}</span>
          <span className="col-span-2">{m.endurance_col_distance()}</span>
          <span className="col-span-2">{m.endurance_col_duration()}</span>
          <span className="col-span-2">{m.endurance_col_heart()}</span>
        </div>
        {query.isPending ? (
          <>
            <p role="status" className="sr-only">
              {m.endurance_loading()}
            </p>
            <Skeleton />
          </>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((activity) => (
              <Item userId={userId} key={activity.id} activity={activity} timeZone={timeZone} />
            ))}
          </ul>
        )}
      </div>
      {query.isFetchNextPageError && <LoadError onRetry={() => void query.fetchNextPage()} />}
      {query.hasNextPage && !query.isFetchNextPageError && (
        <button
          type="button"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          className="self-center rounded-md border border-primary bg-surface px-4 py-2 font-semibold text-primary hover:bg-surface-muted disabled:opacity-60"
        >
          {query.isFetchingNextPage ? m.endurance_loading() : m.endurance_more()}
        </button>
      )}
    </section>
  );
}
