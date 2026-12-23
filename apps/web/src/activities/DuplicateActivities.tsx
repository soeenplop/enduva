import type { ActivityDuplicatesPairsItem, DuplicateRecording } from '@enduva/api-client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { primaryButton, secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { leaveOnSessionError, readHealth, settle } from '../strength/queries';
import { formatClock, formatDistance, formatStart } from './format';
import { confirmMerge, getDuplicates } from './functions';
import { activityTypeName, box, LoadError, sourceName, useAccountGuard } from './ui';

function label(item: DuplicateRecording) {
  return item.device ? `${item.device} · ${sourceName[item.source]()}` : sourceName[item.source]();
}

function Comparison({
  pair,
  userId,
  timeZone,
  onMerged,
}: Readonly<{ pair: ActivityDuplicatesPairsItem; userId: string; timeZone: string; onMerged: () => void }>) {
  const { recommended, alternative } = pair;
  const [keep, setKeep] = useState(recommended);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const other = keep.id === recommended.id ? alternative : recommended;
  const client = useQueryClient();
  const locale = getLocale();
  async function merge() {
    if (!window.confirm(m.duplicates_confirm({ keep: label(keep), remove: label(other) }))) return;
    setPending(true);
    setError(false);
    const result = await settle(
      confirmMerge({ data: { userId, keepId: keep.id, keepTag: keep.tag, removeId: other.id, removeTag: other.tag } }),
    );
    if (!result.ok && leaveOnSessionError(result.error, '/endurance')) return;
    if (result.ok) onMerged();
    else setError(true);
    await Promise.all(
      ['activities', 'training-load', 'vo2max', 'plan'].map((key) =>
        client.invalidateQueries({ queryKey: [key, userId] }),
      ),
    );
    setPending(false);
  }
  return (
    <fieldset disabled={pending} className="flex flex-col gap-3 border-t border-border py-4">
      <legend className="font-semibold">
        {activityTypeName(keep.sport, null)} · {formatStart(recommended.startedAt, locale, timeZone)}
      </legend>
      <div className="grid gap-3 md:grid-cols-2">
        {[recommended, alternative].map((item) => (
          <div
            key={item.id}
            className={`rounded-lg border p-3 ${keep.id === item.id ? 'border-primary bg-surface-muted' : 'border-border'}`}
          >
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                className="mt-1 accent-primary"
                name={recommended.tag + alternative.tag}
                checked={keep.id === item.id}
                onChange={() => setKeep(item)}
              />
              <span className="min-w-0 break-words">
                <span className="font-semibold">{label(item)}</span>
                {item.id === recommended.id && (
                  <span className="ml-2 text-small text-primary">{m.duplicates_recommended()}</span>
                )}
                <span className="block text-small tabular-nums">
                  {formatStart(item.startedAt, locale, timeZone)} · {formatDistance(item.distanceM, locale, item.sport)}{' '}
                  · {formatClock(item.durationS)}
                </span>
                <span className="block text-small text-muted">
                  {m.duplicates_detail({
                    samples: String(item.samples),
                    laps: String(item.laps),
                    metrics: String(item.metrics),
                  })}
                  {item.route && ' · GPS'}
                </span>
              </span>
            </label>
            <Link
              className="ml-6 text-small font-semibold text-primary underline"
              to="/endurance/$activityId"
              params={{ activityId: item.id }}
            >
              {m.duplicates_view()}
            </Link>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {m.duplicates_failed()}
        </p>
      )}
      <button type="button" className={`${primaryButton} self-start`} onClick={() => void merge()}>
        {m.duplicates_merge()}
      </button>
    </fieldset>
  );
}

export function DuplicateActivities({ userId, timeZone }: Readonly<{ userId: string; timeZone: string }>) {
  const [merged, setMerged] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['activities', userId, 'duplicates'],
    queryFn: ({ pageParam }) =>
      readHealth(getDuplicates({ data: { userId, ...(pageParam && { cursor: pageParam }) } })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page && typeof page === 'object' ? (page.nextCursor ?? undefined) : undefined),
  });
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages);
  const pairs = pages.flatMap((page) => (page && typeof page === 'object' ? page.pairs : []));
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} message={m.duplicates_unavailable()} />;
  if (!pairs.length && !merged) return null;
  return (
    <section className={`${box} p-4`}>
      {merged && (
        <p role="status" className="text-primary">
          {m.duplicates_merged()}
        </p>
      )}
      {pairs.length > 0 && (
        <details>
          <summary className="cursor-pointer font-semibold text-primary">
            {m.duplicates_title()} · {pairs.length}
            {query.hasNextPage ? '+' : ''}
          </summary>
          <p className="my-4 text-small text-muted">{m.duplicates_hint()}</p>
          {pairs.map((pair) => (
            <Comparison
              key={pair.recommended.tag + pair.alternative.tag}
              pair={pair}
              userId={userId}
              timeZone={timeZone}
              onMerged={() => setMerged(true)}
            />
          ))}
          {query.hasNextPage && (
            <button
              type="button"
              className={secondaryButton}
              disabled={query.isFetching}
              onClick={() => void query.fetchNextPage()}
            >
              {m.endurance_more()}
            </button>
          )}
        </details>
      )}
    </section>
  );
}
