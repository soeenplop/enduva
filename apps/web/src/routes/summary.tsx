import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { LoadError, useAccountGuard } from '../activities/ui';
import { secondaryButton } from '../components/form';
import { Icon, type IconName } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { ConsentRequired } from '../consent/ConsentRequired';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { addDays, dayLabel, isDay } from '../plan/week';
import { nextSummaryWeek } from '../summary/navigation';
import { weeklySummaryQuery } from '../summary/queries';
import { WeeklySummaryView } from '../summary/WeeklySummaryView';

export interface SummarySearch {
  /** Any day of the week to show; the last complete week without one. */
  readonly week?: string;
}

/** The weekly summary of training and nutrition (task 4.7). Signed in only. */
export const Route = createFileRoute('/summary')({
  validateSearch: (search: Record<string, unknown>): SummarySearch => {
    const week = search['week'];
    return isDay(week) ? { week } : {};
  },
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  head: () => ({ meta: [{ title: `${m.summary_title()} · ${m.meta_title()}` }] }),
  component: SummaryPage,
});

function WeekStep({ week, label, icon }: Readonly<{ week: string; label: string; icon: IconName }>) {
  return (
    <Link to="/summary" search={{ week }} aria-label={label} className={`${secondaryButton} size-11 p-0`}>
      <Icon name={icon} />
    </Link>
  );
}

function SummaryPage() {
  const { userId } = Route.useRouteContext();
  const { week } = Route.useSearch();
  const query = useQuery(weeklySummaryQuery(userId, week));
  useAccountGuard([query.data], '/summary');
  const summary = typeof query.data === 'object' ? query.data : null;
  const locale = getLocale();
  const next = summary === null ? undefined : nextSummaryWeek(summary);
  return (
    <>
      <PageHeader id="summary-title" title={m.summary_title()} subtitle={m.summary_subtitle()} />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {summary !== null && (
          <nav aria-label={m.summary_week_nav()} className="flex flex-wrap items-center gap-2">
            <WeekStep week={addDays(summary.weekStart, -7)} label={m.summary_week_previous()} icon="chevronLeft" />
            {next !== undefined && <WeekStep week={next} label={m.summary_week_next()} icon="chevronRight" />}
            <h2 className="text-lead font-bold" aria-live="polite">
              {`${dayLabel(summary.weekStart, locale, { day: 'numeric', month: 'short' })} – ${dayLabel(summary.weekEnd, locale, { day: 'numeric', month: 'short', year: 'numeric' })}`}
            </h2>
            {week !== undefined && (
              <Link to="/summary" search={{}} className={`${secondaryButton} ml-auto min-h-11`}>
                {m.summary_week_latest()}
              </Link>
            )}
          </nav>
        )}
        {query.isError && <LoadError onRetry={() => void query.refetch()} message={m.summary_error()} />}
        {query.isPending && <p className="text-muted">{m.summary_loading()}</p>}
        {query.data === 'consent_required' && <ConsentRequired text={m.summary_consent_hidden()} />}
        {summary !== null && <WeeklySummaryView summary={summary} locale={locale} />}
      </div>
    </>
  );
}
