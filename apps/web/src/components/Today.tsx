import { useSyncExternalStore } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { CaptureButton } from './CaptureButton';
import { eyebrow } from './form';
import { Icon, type IconName } from './icons';
import { PageHeader } from './PageHeader';

const cardBox = 'rounded-lg border border-border bg-surface p-4 lg:p-6';
const pill =
  'inline-flex items-center gap-1 rounded-pill bg-surface-muted px-2 py-1 text-caption font-semibold text-muted';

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

/** A value that doesn't exist yet: a dash on screen, "no data yet" for screen readers. */
function NoValue({ className }: Readonly<{ className: string }>) {
  return (
    <>
      <span aria-hidden="true" className={className}>
        —
      </span>
      <span className="sr-only">{m.today_no_data()}</span>
    </>
  );
}

function Soon() {
  return (
    <span className={pill}>
      <span aria-hidden="true" className="size-1.5 rounded-pill border border-outline" />
      {m.today_soon()}
    </span>
  );
}

function SessionCard({
  label,
  color,
  icon,
  title,
  text,
}: Readonly<{ label: string; color: string; icon: IconName; title: string; text: string }>) {
  return (
    <article className={`${cardBox} flex flex-col justify-between gap-4`}>
      <div className="flex flex-col gap-2">
        <p className={`flex items-center justify-between gap-2 ${eyebrow} ${color}`}>
          {label}
          <Icon name={icon} />
        </p>
        <h2 className="text-lead">{title}</h2>
        <p className="text-small text-muted">{text}</p>
      </div>
      <footer className="border-t border-border pt-2">
        <Soon />
      </footer>
    </article>
  );
}

/**
 * The "Tagesübersicht" of the Stitch web app screens, as an honest empty state: the design's cards (form and weekly
 * goal, today's endurance and strength session, nutrition balance, recent sessions) with no sample numbers. Each
 * fills with its feature (training load 1.12c, strength logging in Phase 2, nutrition in Phase 3, watch sync).
 */
export function Today() {
  const date = useSyncExternalStore(subscribeToToday, todayLine, () => undefined);
  return (
    <>
      <PageHeader
        id="today-title"
        title={m.today_title()}
        subtitle={date}
        actions={
          <>
            <span className={pill}>
              <span aria-hidden="true" className="size-2 rounded-pill border border-outline" />
              {m.today_sync()}
            </span>
            <span className="hidden lg:contents">
              <CaptureButton />
            </span>
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 lg:gap-8">
        <div className="grid items-stretch gap-4 lg:grid-cols-12 lg:gap-6">
          <article className={`${cardBox} flex flex-col justify-between gap-4 lg:col-span-5 lg:gap-6`}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h2 className={`${eyebrow} font-body text-muted`}>{m.today_form()}</h2>
                <p className="flex flex-wrap items-center gap-2">
                  <NoValue className="font-headline text-metric font-bold text-primary" />
                  <Soon />
                </p>
              </div>
              <span className="text-primary">
                <Icon name="ecgHeart" size={24} />
              </span>
            </div>
            <p className="text-body-md text-muted">{m.today_form_text()}</p>
            <div className="flex flex-col gap-2 border-t border-border pt-4">
              <p className="flex items-center justify-between gap-2">
                <span className="text-label font-semibold">{m.today_momentum()}</span>
                <NoValue className="text-small font-semibold text-primary" />
              </p>
              <div aria-hidden="true" className="grid grid-cols-7 gap-1">
                {Array.from({ length: 7 }, (_, day) => (
                  <span key={day} className="h-2 rounded-sm bg-surface-strong" />
                ))}
              </div>
            </div>
          </article>
          <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7 lg:gap-6">
            <SessionCard
              label={m.today_endurance()}
              color="text-primary"
              icon="directionsRun"
              title={m.today_endurance_title()}
              text={m.today_endurance_text()}
            />
            <SessionCard
              label={m.today_strength()}
              color="text-secondary"
              icon="fitnessCenter"
              title={m.today_strength_title()}
              text={m.today_strength_text()}
            />
            <article className={`${cardBox} flex flex-col gap-4 sm:col-span-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-lead">
                  <Icon name="restaurant" />
                  {m.today_nutrition()}
                </h2>
                <p className="flex items-baseline gap-1">
                  <NoValue className="font-headline text-lead font-bold text-primary" />
                  <span className="text-small font-semibold text-muted">kcal</span>
                </p>
              </div>
              <ul className="grid grid-cols-1 gap-3 min-[22.5rem]:grid-cols-3 sm:gap-4">
                {[m.today_carbs(), m.today_protein(), m.today_fat()].map((macro) => (
                  <li key={macro} className="flex min-w-0 flex-col gap-1">
                    <span className="flex items-center justify-between gap-1 text-caption font-semibold text-muted">
                      <span className="truncate">{macro}</span>
                      <NoValue className="tabular-nums" />
                    </span>
                    <span aria-hidden="true" className="h-2 rounded-pill bg-surface-strong" />
                  </li>
                ))}
              </ul>
              <p className="text-small text-muted">{m.today_nutrition_text()}</p>
            </article>
          </div>
        </div>
        <section aria-labelledby="recent-title" className={`${cardBox} flex flex-col gap-2`}>
          <h2 id="recent-title" className="text-lead">
            {m.today_recent()}
          </h2>
          <p className="text-small text-muted">{m.today_recent_empty()}</p>
        </section>
      </div>
    </>
  );
}
