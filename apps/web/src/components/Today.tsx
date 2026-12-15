import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { activityPagesQuery } from '../activities/queries';
import type { ConsentList } from '../consent/functions';
import { consentsQuery } from '../consent/queries';
import { hevyQuery } from '../integrations/HevySection';
import { browserTimeZone } from '../nutrition/DiaryUi';
import { diaryDayQuery, loaded, targetsQuery } from '../nutrition/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { planWeekQuery } from '../plan/queries';
import { localToday, mondayOf } from '../plan/week';
import { workoutPagesQuery } from '../strength/queries';
import { weeklySummaryQuery } from '../summary/queries';
import { recentSessions, sessionDays, weekMomentum } from '../today/model';
import { type Slot, SyncPill, TodayCards, type TodayData } from '../today/TodayCards';
import { CaptureButton } from './CaptureButton';
import { PageHeader } from './PageHeader';

/** The ISO 8601 week number of a local date. */
export function isoWeek(date: Date): number {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  // The week belongs to the year of its Thursday; week 1 is the one with 4 January.
  day.setUTCDate(day.getUTCDate() + 3 - ((day.getUTCDay() + 6) % 7));
  const january4 = new Date(Date.UTC(day.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((day.getTime() - january4.getTime()) / 86_400_000 - 3 + ((january4.getUTCDay() + 6) % 7)) / 7);
}

export function subscribeToToday(onChange: () => void) {
  window.addEventListener('focus', onChange);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    window.removeEventListener('focus', onChange);
    document.removeEventListener('visibilitychange', onChange);
  };
}

/**
 * "Sunday, 29 November · Week 48" in the browser's time zone. Rendered only after hydration (the server's date could be
 * another day); a string, so the snapshot stays equal between renders.
 */
export const todayLine = () => {
  const today = new Date();
  return m.today_date({
    date: new Intl.DateTimeFormat(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(today),
    week: String(isoWeek(today)),
  });
};

/** Whether the health data may be shown; while the consents are unknown (e.g. a failed load), the API decides. */
const healthGranted = (consents: ConsentList | undefined) =>
  Array.isArray(consents) ? consents.some((c) => c.purpose === 'health_data' && c.granted) : true;

/** A query's answer as a card's slot: loading, failed, consent missing, or the loaded value. */
function slotOf<T extends object>(query: { isError: boolean; data: unknown }, value: T | undefined): Slot<T> {
  if (query.isError) return 'error';
  if (query.data === 'consent_required') return 'consent';
  return value ?? 'loading';
}

/**
 * The "Tagesübersicht" of the Stitch web app screens (#674): form and weekly goal, today's endurance and strength
 * sessions of the plan, today's nutrition against the targets and the recent sessions, from the queries the other pages
 * use. Health data only with the consent; the plan holds none, so its cards show without it.
 */
export function Today({ userId }: Readonly<{ userId: string }>) {
  const date = useSyncExternalStore(subscribeToToday, todayLine, () => undefined);
  const today = useSyncExternalStore(subscribeToToday, localToday, () => null);
  const consents = useQuery(consentsQuery(userId));
  const health = healthGranted(consents.data);
  // Wait for the consents before reading health data; only a failed load leaves the decision to the API.
  const on = today !== null && !consents.isPending && health;
  const day = today ?? '2000-01-01';
  const monday = mondayOf(day);
  const timeZone = today === null ? 'UTC' : browserTimeZone();

  const summary = useQuery({ ...weeklySummaryQuery(userId, day), enabled: on });
  const plan = useQuery({ ...planWeekQuery(userId, monday), enabled: today !== null });
  const diary = useQuery({ ...diaryDayQuery(userId, day), enabled: on });
  const targets = useQuery({ ...targetsQuery(userId, day), enabled: on });
  const activities = useInfiniteQuery({ ...activityPagesQuery(userId, {}), enabled: on });
  const workouts = useInfiniteQuery({ ...workoutPagesQuery(userId), enabled: on });
  const hevy = useQuery(hevyQuery(userId));

  const firstActivities = activities.data?.pages[0];
  const firstWorkouts = workouts.data?.pages[0];
  // No `useAccountGuard` here: home never redirects (see routes/index.tsx). A signed-out or other-account answer
  // leaves its card loading while the viewer query switches the page.

  const activityRows = loaded(firstActivities)?.items;
  const workoutRows = loaded(firstWorkouts)?.items;
  const weekSummary = loaded(summary.data);
  const recent =
    activityRows === undefined || workoutRows === undefined ? undefined : recentSessions(activityRows, workoutRows);
  const momentum =
    weekSummary === undefined || activityRows === undefined || workoutRows === undefined
      ? undefined
      : weekMomentum(sessionDays([...activityRows, ...workoutRows], timeZone), weekSummary.weekStart, day);
  const diaryDay = loaded(diary.data);
  const targetAnswer = loaded(targets.data);

  const data: TodayData = {
    today: day,
    timeZone,
    week: !health
      ? 'consent'
      : activities.isError || workouts.isError
        ? 'error'
        : slotOf(summary, weekSummary && momentum && { summary: weekSummary, momentum }),
    plan: plan.isError ? 'error' : (loaded(plan.data) ?? 'loading'),
    nutrition: !health
      ? 'consent'
      : targets.isError
        ? 'error'
        : slotOf(diary, diaryDay && targetAnswer && { day: diaryDay, target: targetAnswer.target }),
    recent: !health
      ? 'consent'
      : activities.isError || workouts.isError
        ? 'error'
        : workouts.data?.pages[0] === 'consent_required'
          ? 'consent'
          : (recent ?? 'loading'),
  };

  return (
    <>
      <PageHeader
        id="today-title"
        title={m.today_title()}
        subtitle={date}
        actions={
          <>
            <SyncPill hevy={loaded(hevy.data)} />
            <span className="hidden lg:contents">
              <CaptureButton />
            </span>
          </>
        }
      />
      {today === null ? <p className="text-muted">{m.today_loading()}</p> : <TodayCards data={data} />}
    </>
  );
}
