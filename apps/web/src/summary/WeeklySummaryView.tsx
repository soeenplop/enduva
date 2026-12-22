import type { ActivitySport, WeeklySummary } from '@enduva/api-client';
import { box, sportName } from '../activities/ui';
import { formatDistance, formatHours } from '../activities/format';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { loadUnit } from '../training-load/LoadPanel';

// The weekly summary (task 4.7): what stood out, then the training and nutrition numbers of the week. Every line comes
// from the API's numbers; nothing is written by a model.

const HIGHLIGHTS: Readonly<Record<string, () => string>> = {
  plan_complete: m.summary_highlight_plan_complete,
  plan_missed: m.summary_highlight_plan_missed,
  no_training: m.summary_highlight_no_training,
  high_rpe: m.summary_highlight_high_rpe,
  kcal_on_target: m.summary_highlight_kcal_on_target,
  kcal_above_target: m.summary_highlight_kcal_above_target,
  kcal_below_target: m.summary_highlight_kcal_below_target,
  protein_low: m.summary_highlight_protein_low,
  few_days_logged: m.summary_highlight_few_days_logged,
  no_nutrition: m.summary_highlight_no_nutrition,
};

const integer = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
const decimal = (value: number, locale: string, signed = false) =>
  new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
    ...(signed && { signDisplay: 'exceptZero' }),
  }).format(value);
const kg = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilogram', maximumFractionDigits: 0 }).format(value);
const isSport = (sport: string): sport is ActivitySport => sport in sportName;

function Stat({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-caption font-semibold text-muted">{label}</dt>
      <dd className="font-headline text-lead font-bold tabular-nums">{value}</dd>
    </div>
  );
}

function Training({ training, locale }: Readonly<{ training: WeeklySummary['training']; locale: string }>) {
  const { plan, strength, fitness } = training;
  return (
    <section aria-labelledby="summary-training" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
      <h2 id="summary-training" className="flex items-center gap-2 text-lead font-bold">
        <Icon name="directionsRun" />
        {m.summary_training()}
      </h2>
      <p>
        {plan === null
          ? m.summary_no_plan()
          : m.summary_plan({
              done: String(plan.done),
              planned: plan.planned,
              percent: String(plan.completionPercent),
            })}
        {plan !== null && plan.skipped > 0 && ` ${m.summary_plan_skipped({ count: String(plan.skipped) })}`}
      </p>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label={m.summary_sessions()} value={integer(training.sessions, locale)} />
        <Stat label={m.summary_time()} value={formatHours(training.durationS, locale)} />
        <Stat label={m.summary_distance()} value={formatDistance(training.distanceM, locale)} />
        <Stat
          label={m.summary_load_unit({ unit: loadUnit(training.loadModel) })}
          value={training.load === null ? '—' : integer(training.load, locale)}
        />
      </dl>
      {training.unscoredSessions > 0 && (
        <p className="text-small text-muted">{m.summary_load_unscored({ count: String(training.unscoredSessions) })}</p>
      )}
      {training.averageRpe !== null && (
        <p className="text-small">
          {m.summary_rpe({ rpe: decimal(training.averageRpe, locale), count: training.rpeRatings })}
        </p>
      )}
      {training.sports.length > 0 && (
        <ul className="flex flex-col gap-1 text-small">
          {training.sports.map((sport) => (
            <li key={sport.sport}>
              {m.summary_sport({
                sport: isSport(sport.sport) ? sportName[sport.sport]() : sport.sport,
                count: String(sport.sessions),
                time: formatHours(sport.durationS, locale),
                distance: formatDistance(sport.distanceM, locale, isSport(sport.sport) ? sport.sport : undefined),
              })}
            </li>
          ))}
        </ul>
      )}
      {strength.workouts > 0 && (
        <p className="text-small">
          {m.summary_strength({
            count: String(strength.workouts),
            time: formatHours(strength.durationS, locale),
            sets: strength.workingSets,
            volume: kg(strength.volumeKg, locale),
          })}
        </p>
      )}
      {fitness !== null && (
        <p className="text-small text-muted">
          {fitness.ctlChange === null
            ? m.summary_fitness({ ctl: decimal(fitness.ctl, locale), tsb: decimal(fitness.tsb, locale, true) })
            : m.summary_fitness_change({
                ctl: decimal(fitness.ctl, locale),
                change: decimal(fitness.ctlChange, locale, true),
                tsb: decimal(fitness.tsb, locale, true),
              })}
        </p>
      )}
    </section>
  );
}

function Nutrition({ nutrition, locale }: Readonly<{ nutrition: WeeklySummary['nutrition']; locale: string }>) {
  const intake = nutrition.averageIntake;
  const target = nutrition.averageTarget;
  const value = (key: 'kcal' | 'proteinG' | 'carbsG' | 'fatG', unit: string) => {
    const shown = `${integer(intake?.[key] ?? 0, locale)} ${unit}`;
    return target === null ? shown : `${shown} / ${integer(target[key], locale)} ${unit}`;
  };
  return (
    <section aria-labelledby="summary-nutrition" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
      <h2 id="summary-nutrition" className="flex items-center gap-2 text-lead font-bold">
        <Icon name="restaurant" />
        {m.summary_nutrition()}
      </h2>
      <p>{m.summary_days_logged({ count: String(nutrition.daysLogged) })}</p>
      {intake !== null && (
        <>
          <p className="text-small text-muted">
            {target === null ? m.summary_average_intake() : m.summary_average_intake_target()}
          </p>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label={m.summary_energy()} value={value('kcal', 'kcal')} />
            <Stat label={m.today_protein()} value={value('proteinG', 'g')} />
            <Stat label={m.today_carbs()} value={value('carbsG', 'g')} />
            <Stat label={m.today_fat()} value={value('fatG', 'g')} />
          </dl>
          <p className="text-small">
            {nutrition.daysWithTarget === 0
              ? m.summary_no_target()
              : m.summary_days_on_target({
                  count: String(nutrition.daysOnTarget),
                  total: String(nutrition.daysWithTarget),
                })}
          </p>
        </>
      )}
    </section>
  );
}

/** The summary of one week: highlights, training, nutrition. */
export function WeeklySummaryView({ summary, locale }: Readonly<{ summary: WeeklySummary; locale: string }>) {
  const highlights = summary.highlights.flatMap((code) => HIGHLIGHTS[code]?.() ?? []);
  return (
    <div className="flex flex-col gap-4">
      {!summary.complete && <p className="text-small text-muted">{m.summary_in_progress()}</p>}
      {highlights.length > 0 && (
        <section aria-labelledby="summary-highlights" className={`${box} flex flex-col gap-2 border-primary p-4`}>
          <h2 id="summary-highlights" className="flex items-center gap-2 font-bold">
            <span className="text-primary">
              <Icon name="star" />
            </span>
            {m.summary_highlights()}
          </h2>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {highlights.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </section>
      )}
      <Training training={summary.training} locale={locale} />
      <Nutrition nutrition={summary.nutrition} locale={locale} />
    </div>
  );
}
