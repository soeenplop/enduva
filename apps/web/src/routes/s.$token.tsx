import type { PublicActivityShare } from '@enduva/api-client';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, notFound } from '@tanstack/react-router';
import {
  formatClock,
  formatDistance,
  formatElevation,
  formatFullStart,
  formatPace,
  formatSpeed,
  paceUnitM,
} from '../activities/format';
import { mapConfigQuery } from '../activities/queries';
import { SplitsTable } from '../activities/SplitsTable';
import { box, SportIcon, sportName } from '../activities/ui';
import { pageTitle } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { publicShareQuery } from '../shares/queries';
import { RedactedRouteMap } from '../shares/RedactedRouteMap';

const PUBLIC_SHARE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

export const Route = createFileRoute('/s/$token')({
  headers: () => PUBLIC_SHARE_HEADERS,
  loader: async ({ context, params }) => {
    const [outcome] = await Promise.all([
      context.queryClient.fetchQuery(publicShareQuery(params.token)),
      context.queryClient.ensureQueryData(mapConfigQuery),
    ]);
    if (outcome.status === 'not_found') throw notFound();
    return {
      outcome,
      title:
        outcome.status === 'ok'
          ? (outcome.share.title ?? sportName[outcome.share.sport]())
          : m.public_share_unavailable_title(),
    };
  },
  head: ({ loaderData }) => ({
    meta: [
      { name: 'referrer', content: 'no-referrer' },
      { name: 'robots', content: 'noindex, nofollow' },
      { title: `${loaderData?.title ?? m.public_share_badge()} · ${m.meta_title()}` },
    ],
  }),
  notFoundComponent: ShareNotFound,
  component: PublicSharePage,
});

function Missing() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{m.today_no_data()}</span>
    </>
  );
}

function ShareNotFound() {
  return (
    <section
      aria-labelledby="public-share-not-found-title"
      className={`${box} mx-auto flex max-w-lg flex-col items-start gap-4 p-6`}
    >
      <h1 id="public-share-not-found-title" className={pageTitle}>
        {m.public_share_not_found_title()}
      </h1>
      <p className="text-body-md text-muted">{m.public_share_not_found_body()}</p>
      <a href="/" className="font-semibold text-primary underline">
        {m.back_home()}
      </a>
    </section>
  );
}

function ShareUnavailable() {
  return (
    <section
      aria-labelledby="public-share-unavailable-title"
      className={`${box} mx-auto flex max-w-lg flex-col items-start gap-4 p-6`}
    >
      <h1 id="public-share-unavailable-title" className={pageTitle}>
        {m.public_share_unavailable_title()}
      </h1>
      <p className="text-body-md text-muted">{m.public_share_unavailable_body()}</p>
    </section>
  );
}

function PublicKeyMetrics({ share }: Readonly<{ share: PublicActivityShare }>) {
  const locale = getLocale();
  const isRide = paceUnitM(share.sport) === null;
  const shownTimeS = share.movingTimeS ?? share.durationS;
  const showElapsedSub = share.movingTimeS !== null && Math.round(share.movingTimeS) !== Math.round(share.durationS);
  const speed = share.avgSpeedMps ?? (share.distanceM === null ? null : share.distanceM / shownTimeS);
  const paceOrSpeed =
    share.pace !== null
      ? formatPace(share.pace)
      : isRide && speed !== null && Number.isFinite(speed) && speed > 0
        ? formatSpeed(speed, locale)
        : null;

  const gridCols = share.includeHeartRate ? 'md:grid-cols-5' : 'md:grid-cols-4';

  return (
    <section aria-label={m.public_share_badge()} className={`grid grid-cols-2 gap-3 ${gridCols} lg:gap-4`}>
      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">{m.activity_metric_distance()}</span>
        <span className="font-headline text-metric leading-tight font-bold text-primary tabular-nums">
          {share.distanceM === null ? <Missing /> : formatDistance(share.distanceM, locale, share.sport)}
        </span>
      </article>

      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">
          {share.movingTimeS !== null ? m.activity_metric_moving_time() : m.activity_metric_duration()}
        </span>
        <span className="font-headline text-metric leading-tight font-bold tabular-nums">
          {formatClock(shownTimeS)}
        </span>
        {showElapsedSub && (
          <span className="text-caption text-muted tabular-nums">
            {m.activity_metric_elapsed({ value: formatClock(share.durationS) })}
          </span>
        )}
      </article>

      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">
          {isRide ? m.activity_metric_avg_speed() : m.activity_metric_avg_pace()}
        </span>
        <span className="font-headline text-metric leading-tight font-bold tabular-nums">
          {paceOrSpeed ?? <Missing />}
        </span>
      </article>

      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">{m.activity_metric_elevation()}</span>
        <span className="font-headline text-metric leading-tight font-bold tabular-nums">
          {share.elevationGainM === null ? <Missing /> : `+${formatElevation(share.elevationGainM, locale)}`}
        </span>
      </article>

      {share.includeHeartRate && (
        <article className={`${box} col-span-2 flex flex-col gap-1 p-4 md:col-span-1`}>
          <span className="text-small text-muted">{m.activity_metric_avg_hr()}</span>
          <span className="font-headline text-metric leading-tight font-bold tabular-nums">
            {share.avgHeartRate == null ? <Missing /> : `${Math.round(share.avgHeartRate)} bpm`}
          </span>
          {share.maxHeartRate != null && (
            <span className="text-caption text-muted tabular-nums">
              {m.activity_metric_max_hr({ value: String(Math.round(share.maxHeartRate)) })}
            </span>
          )}
        </article>
      )}
    </section>
  );
}

/**
 * Unauthenticated public share page (`/s/$token`, task 1.10b, #47).
 * Renders strictly allowlisted fields of `PublicActivityShare`, never touches user session state,
 * and initializes zero map/tile requests unless redacted `segmentPolylines` are present.
 */
function PublicSharePage() {
  const { outcome } = Route.useLoaderData();
  const { styleUrl } = useSuspenseQuery(mapConfigQuery).data;

  if (outcome.status !== 'ok') return <ShareUnavailable />;

  const { share } = outcome;
  const locale = getLocale();
  const title = share.title ?? sportName[share.sport]();
  const dateLabel = formatFullStart(share.startedAt, locale, share.timeZone);
  const segmentPolylines = share.includeRoute ? (share.route?.segmentPolylines ?? []) : [];

  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-pill bg-surface-muted px-3 py-1 text-caption font-semibold text-primary">
            <span aria-hidden="true" className="size-1.5 rounded-pill bg-primary" />
            {m.public_share_badge()}
          </span>
          {!share.includeRoute && (
            <span className="rounded-pill bg-surface-muted px-3 py-1 text-caption font-semibold text-muted">
              {m.public_share_route_hidden_badge()}
            </span>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-3">
          <SportIcon sport={share.sport} />
          <div className="flex min-w-0 flex-col">
            <h1 id="public-share-title" className="text-title leading-[1.875rem] font-bold break-words">
              {title}
            </h1>
            <p className="text-small text-muted">{dateLabel}</p>
          </div>
        </div>

        {share.description !== null && <p className="text-body-md text-pretty text-muted">{share.description}</p>}
      </header>

      <PublicKeyMetrics share={share} />

      {!share.includeHeartRate && <p className="text-small text-muted">{m.public_share_hr_hidden_note()}</p>}

      <section aria-labelledby="public-share-map-title" className={`${box} flex flex-col gap-3 p-4 lg:p-6`}>
        <h2 id="public-share-map-title" className="text-lead">
          {m.activity_map_title()}
        </h2>
        {!share.includeRoute ? (
          <div className="flex flex-col items-center justify-center gap-1 rounded-md border border-border bg-surface-muted p-6 text-center">
            <span className="text-label font-semibold text-text">{m.public_share_route_hidden_title()}</span>
            <p className="text-small text-muted">{m.public_share_route_hidden_body()}</p>
          </div>
        ) : segmentPolylines.length === 0 ? (
          <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">
            {m.public_share_route_empty_body()}
          </p>
        ) : (
          <RedactedRouteMap
            segmentPolylines={segmentPolylines}
            styleUrl={styleUrl}
            ariaLabel={m.public_share_map_aria()}
            testId="public-share-map"
          />
        )}
      </section>

      {share.splits.length > 0 && (
        <SplitsTable splits={share.splits} laps={[]} sport={share.sport} showHeartRate={share.includeHeartRate} />
      )}

      <footer className="pt-2 text-center text-caption text-muted">{m.public_share_footer()}</footer>
    </div>
  );
}
