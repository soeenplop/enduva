import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { ActivityIndexList } from '../activities/ActivityIndexList';
import { ActivityList } from '../activities/ActivityList';
import { DuplicateActivities } from '../activities/DuplicateActivities';
import { Calendar } from '../activities/Calendar';
import { Filters } from '../activities/Filters';
import { PersonalRecordsSection } from '../activities/PersonalRecords';
import { validateSearch } from '../activities/search';
import { dayDate, dayOf, isoWeekOf } from '../activities/time';
import { WeekTotals } from '../activities/Totals';
import { box, useAccountGuard } from '../activities/ui';
import { viewerQuery } from '../auth/queries';
import { primaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import type { ConsentList } from '../consent/functions';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { profileQuery } from '../profile/queries';
import { TrainingLoadSection } from '../training-load/TrainingLoad';
import { Vo2maxSection } from '../vo2max/Vo2max';

export const Route = createFileRoute('/endurance')({
  validateSearch,
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  // The profile has the account and its time zone, which sets the weeks, months and days on this page.
  loader: async ({ context, location }) => {
    const profile = await context.queryClient.ensureQueryData(profileQuery);
    if (profile === null) {
      // The API refused the session and the server dropped it; the cached viewer goes too (see /profile).
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      context.queryClient.removeQueries({ queryKey: profileQuery.queryKey });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    // Whether the health data can be shown decides what the page loads, so it is known before the first render.
    await context.queryClient.ensureQueryData(consentsQuery(profile.me.id));
    // Today in the profile's zone, worked out once by the loader: the server's answer is serialized for hydration,
    // and each later visit (the loader runs again) brings a fresh day.
    return { today: dayOf(new Date(), profile.me.timeZone) };
  },
  head: () => ({ meta: [{ title: `${m.endurance_title()} · ${m.meta_title()}` }] }),
  component: EndurancePage,
});

/**
 * "Ausdauer & Aktivitäten" of the Stitch web screens: weekly and monthly totals, the filter bar and the list or the
 * month calendar, from the activities API (task 1.1), the training load (task 1.12c) and the VO2max trend (task 1.13c).
 */
function EndurancePage() {
  // Every hook before the early return: a refetch can turn the profile into null while the page is mounted.
  const profile = useSuspenseQuery(profileQuery).data;
  const search = Route.useSearch();
  const { today } = Route.useLoaderData();
  const consents = useQuery({ ...consentsQuery(profile?.me.id ?? ''), enabled: profile !== null }).data;
  useAccountGuard([profile]);
  if (profile === null) return null;
  const { id: userId, timeZone } = profile.me;
  const granted = healthDataGranted(consents);
  const date = new Intl.DateTimeFormat(getLocale(), {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(dayDate(today));
  return (
    <>
      <PageHeader
        id="endurance-title"
        title={m.endurance_title()}
        subtitle={m.today_date({ date, week: String(isoWeekOf(today)) })}
        actions={
          <Link to="/endurance/upload" className={`${primaryButton} min-h-11 gap-2`}>
            <Icon name="uploadFile" size={18} />
            {m.endurance_upload()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 lg:gap-6">
        {granted ? (
          <>
            <WeekTotals userId={userId} timeZone={timeZone} today={today} />
            <TrainingLoadSection userId={userId} today={today} />
            <Vo2maxSection userId={userId} today={today} />
            <PersonalRecordsSection userId={userId} timeZone={timeZone} />
            <DuplicateActivities userId={userId} timeZone={timeZone} />
            <Filters search={search} />
            {search.view === 'calendar' ? (
              <Calendar userId={userId} timeZone={timeZone} today={today} search={search} />
            ) : (
              <ActivityList userId={userId} timeZone={timeZone} search={search} />
            )}
          </>
        ) : (
          <>
            <ConsentNotice />
            <ActivityIndexList userId={userId} timeZone={timeZone} />
          </>
        )}
      </div>
    </>
  );
}

/** Whether the health data may be shown; while the consents are unknown (e.g. a failed load), the API decides. */
function healthDataGranted(consents: ConsentList | undefined): boolean {
  return Array.isArray(consents) ? consents.some((c) => c.purpose === 'health_data' && c.granted) : true;
}

/**
 * Activities are health data (Art. 9 GDPR). Without the consent nothing new is stored and what exists is hidden, but
 * it can still be exported and deleted, so the page lists when each activity started and says why.
 */
function ConsentNotice() {
  return (
    <p role="status" className={`${box} flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4`}>
      {m.endurance_consent()}
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}
