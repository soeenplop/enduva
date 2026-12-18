import type { Activity } from '@enduva/api-client';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useState } from 'react';
import { ActivityEditPanel } from '../activities/ActivityEditPanel';
import { ActivityLoadCard } from '../activities/ActivityLoadCard';
import { AnalysisCard } from '../activities/AnalysisCard';
import { requestActivityAnalysis } from '../activities/analysis.functions';
import { DeleteActivityCard } from '../activities/DeleteActivityCard';
import {
  formatCadence,
  formatClock,
  formatDistance,
  formatElevation,
  formatEnergy,
  formatFullStart,
  formatPace,
  formatSpeed,
  paceUnitM,
} from '../activities/format';
import { activityAnalysisQuery, activityDetailQuery, mapConfigQuery } from '../activities/queries';
import { HeartRateZonesCard } from '../activities/HeartRateZonesCard';
import { RouteMap } from '../activities/RouteMap';
import { metricRunLaps } from '../activities/charts';
import { SplitsTable } from '../activities/SplitsTable';
import { StreamCharts } from '../activities/StreamCharts';
import { activityTypeName, box, sourceName, SportIcon, useAccountGuard } from '../activities/ui';
import { viewerQuery } from '../auth/queries';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { profileQuery } from '../profile/queries';
import { ConsentRequired } from '../consent/ConsentRequired';
import { ActivitySharePanel } from '../shares/ActivitySharePanel';
import { RevokeShareCard } from '../shares/RevokeShareCard';
import { activityShareQuery } from '../shares/queries';

export const Route = createFileRoute('/endurance_/$activityId')({
  // Prevent Referer headers on map tile requests during both direct SSR loads and client-side navigation.
  headers: () => ({ 'Referrer-Policy': 'no-referrer' }),
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  loader: async ({ context, location, params }) => {
    const [profile] = await Promise.all([
      context.queryClient.ensureQueryData(profileQuery),
      context.queryClient.ensureQueryData(mapConfigQuery),
    ]);
    if (profile === null) {
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      context.queryClient.removeQueries({ queryKey: profileQuery.queryKey });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    const detail = await context.queryClient.fetchQuery({
      ...activityDetailQuery(profile.me.id, params.activityId),
      staleTime: 0,
    });
    if (detail === 'account_changed') throw redirect({ href: location.href });
    if (detail === null) {
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      context.queryClient.removeQueries({ queryKey: profileQuery.queryKey });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    return {
      title:
        detail === 'not_found'
          ? m.activity_not_found_title()
          : detail === 'consent_required'
            ? m.activity_detail_title()
            : (detail.activity.title ?? activityTypeName(detail.activity.sport, detail.activity.subType)),
    };
  },
  head: ({ loaderData }) => ({
    meta: [
      { name: 'referrer', content: 'no-referrer' },
      { title: `${loaderData?.title ?? m.activity_detail_title()} · ${m.meta_title()}` },
    ],
  }),
  component: ActivityDetailPage,
});

function Missing() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{m.today_no_data()}</span>
    </>
  );
}

function ActivityNotFound() {
  return (
    <section
      aria-labelledby="activity-not-found-title"
      className={`${box} mx-auto flex max-w-lg flex-col items-start gap-4 p-6`}
    >
      <h1 id="activity-not-found-title" className="text-title font-bold">
        {m.activity_not_found_title()}
      </h1>
      <p className="text-body-md text-muted">{m.activity_not_found_body()}</p>
      <Link to="/endurance" className={`${secondaryButton} gap-2`}>
        <Icon name="arrowBack" size={18} />
        {m.activity_back()}
      </Link>
    </section>
  );
}

/**
 * The page without the health-data consent: the activity stays hidden, but its share link can be revoked and the
 * activity deleted (02-architecture: deletion stays available).
 */
function ActivityWithoutConsent({ userId, activityId }: Readonly<{ userId: string; activityId: string }>) {
  return (
    <section aria-labelledby="activity-title" className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/endurance" className={`${secondaryButton} gap-2`}>
          <Icon name="arrowBack" size={18} />
          {m.activity_back()}
        </Link>
        <h1 id="activity-title" className="text-title font-bold">
          {m.activity_detail_title()}
        </h1>
      </div>
      <ConsentRequired text={m.activity_consent_hidden()} />
      <RevokeShareCard userId={userId} activityId={activityId} />
      <DeleteActivityCard userId={userId} activityId={activityId} />
    </section>
  );
}

function KeyMetrics({ activity }: Readonly<{ activity: Activity }>) {
  const locale = getLocale();
  const {
    sport,
    distanceM,
    durationS,
    movingTimeS,
    pace,
    avgSpeedMps,
    avgHeartRate,
    maxHeartRate,
    elevationGainM,
    avgCadence,
    energyKcal,
  } = activity;

  const isRide = paceUnitM(sport) === null;
  const shownTimeS = movingTimeS ?? durationS;
  const showElapsedSub = movingTimeS !== null && Math.round(movingTimeS) !== Math.round(durationS);
  const speed = avgSpeedMps ?? (distanceM === null ? null : distanceM / shownTimeS);
  const paceOrSpeed =
    pace !== null
      ? formatPace(pace)
      : isRide && speed !== null && Number.isFinite(speed) && speed > 0
        ? formatSpeed(speed, locale)
        : null;

  const extraParts = [
    elevationGainM !== null ? `+${formatElevation(elevationGainM, locale)}` : null,
    avgCadence !== null ? formatCadence(avgCadence, sport) : null,
  ].filter((part): part is string => part !== null);
  const hasEnergyOnly = extraParts.length === 0 && energyKcal !== null;
  const extraLabel = hasEnergyOnly
    ? m.activity_metric_energy()
    : avgCadence !== null
      ? m.activity_metric_elevation_extra()
      : m.activity_metric_elevation();

  return (
    <section aria-label={m.activity_detail_title()} className="grid grid-cols-2 gap-3 md:grid-cols-5 lg:gap-4">
      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">{m.activity_metric_distance()}</span>
        <span className="font-headline text-metric leading-tight font-bold text-primary tabular-nums">
          {distanceM === null ? <Missing /> : formatDistance(distanceM, locale, sport)}
        </span>
      </article>

      <article className={`${box} flex flex-col gap-1 p-4`}>
        <span className="text-small text-muted">
          {movingTimeS !== null ? m.activity_metric_moving_time() : m.activity_metric_duration()}
        </span>
        <span className="font-headline text-metric leading-tight font-bold tabular-nums">
          {formatClock(shownTimeS)}
        </span>
        {showElapsedSub && (
          <span className="text-caption text-muted tabular-nums">
            {m.activity_metric_elapsed({ value: formatClock(durationS) })}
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
        <span className="text-small text-muted">{m.activity_metric_avg_hr()}</span>
        <span className="font-headline text-metric leading-tight font-bold tabular-nums">
          {avgHeartRate === null ? <Missing /> : `${Math.round(avgHeartRate)} bpm`}
        </span>
        {maxHeartRate !== null && (
          <span className="text-caption text-muted tabular-nums">
            {m.activity_metric_max_hr({ value: String(Math.round(maxHeartRate)) })}
          </span>
        )}
      </article>

      <article className={`${box} col-span-2 flex flex-col gap-1 p-4 md:col-span-1`}>
        <span className="text-small text-muted">{extraLabel}</span>
        <span className="font-headline text-lead leading-tight font-bold tabular-nums">
          {hasEnergyOnly ? (
            formatEnergy(energyKcal, locale)
          ) : extraParts.length > 0 ? (
            extraParts.join(' · ')
          ) : (
            <Missing />
          )}
        </span>
        {!hasEnergyOnly && energyKcal !== null && (
          <span className="text-caption text-muted tabular-nums">{formatEnergy(energyKcal, locale)}</span>
        )}
      </article>
    </section>
  );
}

/**
 * Activity detail page (task 1.6): route map via the first-party tile proxy, downsampled stream charts, splits/laps
 * table, metadata editing (`If-Match` ETag) and deletion, plus the AI analysis (1.9b). Power data, training load
 * (1.12c) and VO2max (1.13) are out of scope for this page so far.
 */
function ActivityDetailPage() {
  const { activityId } = Route.useParams();
  const profile = useSuspenseQuery(profileQuery).data;
  const { styleUrl } = useSuspenseQuery(mapConfigQuery).data;
  const userId = profile?.me.id ?? '';
  const detailQuery = useQuery({
    ...activityDetailQuery(userId, activityId),
    enabled: profile !== null,
  });
  const consents = useQuery({
    ...consentsQuery(userId),
    enabled: profile !== null,
  }).data;
  // The full share (link and settings) only for an activity that is shown: without the health-data consent the
  // revoke-only card asks just whether a link exists (#516).
  const shareState = useQuery({
    ...activityShareQuery(userId, activityId),
    enabled: profile !== null && typeof detailQuery.data === 'object' && detailQuery.data !== null,
  }).data;
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);

  useAccountGuard([profile, detailQuery.data, shareState], `/endurance/${activityId}`);

  if (profile === null) return null;
  const detail = detailQuery.data;
  if (detail === undefined || detail === null || detail === 'account_changed') return null;
  if (detail === 'not_found') return <ActivityNotFound />;
  if (detail === 'consent_required') return <ActivityWithoutConsent userId={userId} activityId={activityId} />;

  const { activity } = detail;
  const locale = getLocale();
  const timeZone = profile.me.timeZone;
  const consentGranted = Array.isArray(consents)
    ? consents.some((c) => c.purpose === 'health_data' && c.granted)
    : true;
  const title = activity.title ?? activityTypeName(activity.sport, activity.subType);
  const subtitle = `${formatFullStart(activity.startedAt, locale, timeZone)} · ${activity.device ?? sourceName[activity.source]()}`;
  const isShared = shareState !== null && shareState !== 'account_changed' && shareState?.status === 'shared';

  return (
    <>
      <header className="mb-4 flex flex-wrap items-center justify-between gap-4 lg:-mx-8 lg:-mt-8 lg:mb-8 lg:min-h-16 lg:border-b lg:border-border lg:px-8 lg:py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Link
            to="/endurance"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-caption font-semibold hover:bg-surface-muted"
          >
            <Icon name="arrowBack" size={16} />
            {m.activity_back()}
          </Link>
          <div className="flex min-w-0 items-center gap-3">
            <SportIcon sport={activity.sport} />
            <div className="flex min-w-0 flex-col">
              <h1 id="activity-title" className="text-title leading-[1.875rem] font-bold">
                {title}
              </h1>
              <p className="text-small text-muted">{subtitle}</p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={sharing}
            onClick={() => {
              setSharing((open) => !open);
              setEditing(false);
            }}
            className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-border bg-surface px-4 py-2 text-label font-semibold text-text hover:bg-surface-muted"
          >
            <span>{m.activity_share_open()}</span>
            {isShared && (
              <span className="rounded-pill bg-surface-muted px-2 py-0.5 text-caption font-semibold text-primary">
                {m.activity_share_active_badge()}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-expanded={editing}
            onClick={() => {
              setEditing((open) => !open);
              setSharing(false);
            }}
            className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md border border-primary bg-surface px-4 py-2 text-label font-semibold text-primary hover:bg-primary hover:text-on-primary"
          >
            <Icon name="edit" size={18} />
            {m.activity_edit_open()}
          </button>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 lg:gap-6">
        {(activity.description !== null || activity.rpe !== null) && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            {activity.description !== null && (
              <p className="min-w-0 flex-1 text-body-md text-pretty text-muted">{activity.description}</p>
            )}
            {activity.rpe !== null && (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-pill bg-surface-muted px-3 py-1 text-caption font-semibold text-primary">
                <span aria-hidden="true" className="size-1.5 rounded-pill bg-primary" />
                {m.activity_rpe_badge({ rpe: String(activity.rpe) })}
              </span>
            )}
          </div>
        )}

        {activity.privateNotes !== null && (
          <aside className={`${box} flex flex-col gap-1 bg-surface-muted p-4`}>
            <span className="text-caption font-semibold text-muted">{m.activity_private_notes_label()}</span>
            <p className="text-body-md text-pretty">{activity.privateNotes}</p>
          </aside>
        )}

        {sharing && (
          <ActivitySharePanel
            userId={profile.me.id}
            activityId={activity.id}
            styleUrl={styleUrl}
            consentGranted={consentGranted}
            onClose={() => setSharing(false)}
          />
        )}

        {editing && (
          <ActivityEditPanel
            userId={profile.me.id}
            detail={detail}
            consentGranted={consentGranted}
            onClose={() => setEditing(false)}
          />
        )}

        <KeyMetrics activity={activity} />

        <ActivityLoadCard load={activity.trainingLoad} />

        <AnalysisCard
          query={activityAnalysisQuery(profile.me.id, activity.id)}
          request={() => requestActivityAnalysis({ data: { userId: profile.me.id, activityId: activity.id } })}
          path={`/endurance/${activity.id}`}
        />

        <RouteMap routePolyline={activity.streams?.routePolyline} styleUrl={styleUrl} />

        <StreamCharts key={activity.id} preview={activity.streams?.preview} sport={activity.sport} summary={activity} />

        <HeartRateZonesCard zones={activity.heartRateZones} />

        <SplitsTable
          splits={activity.streams?.splits ?? []}
          laps={
            activity.source === 'healthkit' && activity.sport === 'run' ? metricRunLaps(activity.laps) : activity.laps
          }
          sport={activity.sport}
        />

        <DeleteActivityCard userId={profile.me.id} activityId={activity.id} />
      </div>
    </>
  );
}
