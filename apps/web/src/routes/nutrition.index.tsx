import type { DailyNutritionTarget, DiaryDay, DiaryEntry, DiaryMeal, DiaryTotals } from '@enduva/api-client';
import { usePreferences } from '../profile/queries';
import { useQuery } from '@tanstack/react-query';
import { EnergyRing } from '../components/EnergyRing';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, primaryButton, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { CombineBar, canCombine, noSelection, type Selection, toggled } from '../nutrition/CombineEntries';
import { addDays, isDay, meals } from '../nutrition/diary';
import { addWater, removeEntry, removeWater } from '../nutrition/diary.functions';
import { EntryPicture } from '../nutrition/EntryFood';
import {
  ConsentRequired,
  formatDay,
  grams,
  kcal,
  mealName,
  NutritionTabs,
  useToday,
  writeErrorText,
} from '../nutrition/DiaryUi';
import { diaryDayQuery, loaded, targetsQuery } from '../nutrition/queries';
import { MeasuredActivity, MedicationAdjustment, MissingInputs, TargetBreakdown } from '../nutrition/Targets';
import { formatAmount, formatServingCount, servingName } from '../nutrition/ui';
import { type Status, useWrite } from '../nutrition/write';
import type { Outcome } from '../strength/outcome';
import { m } from '../paraglide/messages.js';

interface DaySearch {
  readonly date?: string;
  /** Only from food-search links made before the search moved to /nutrition/foods; redirected there. */
  readonly q?: string;
}

export const Route = createFileRoute('/nutrition/')({
  validateSearch: (search: Record<string, unknown>): DaySearch => {
    const q = typeof search['q'] === 'string' ? search['q'].trim().slice(0, 100) : '';
    return { ...(isDay(search['date']) && { date: search['date'] }), ...(q !== '' && { q }) };
  },
  beforeLoad: ({ search }) => {
    if (search.q !== undefined) throw redirect({ to: '/nutrition/foods', search: { q: search.q }, replace: true });
  },
  head: () => ({ meta: [{ title: `${m.diary_title()} · ${m.meta_title()}` }] }),
  component: DiaryPage,
});

/** The daily targets (task 3.5) the totals are shown against. */
type DayTargets = Record<'energyKcal' | 'protein' | 'carbohydrate' | 'fat', number>;

const dayTargets = (target: DailyNutritionTarget): DayTargets => ({
  energyKcal: target.totalKcal,
  protein: target.proteinG,
  carbohydrate: target.carbsG,
  fat: target.fatG,
});

/** The diary (task 3.6): one day's meals, water and totals, with day navigation. */
function DiaryPage() {
  const { userId } = Route.useRouteContext();
  const today = useToday();
  const date = Route.useSearch().date ?? today;
  return (
    <>
      <PageHeader
        id="diary-title"
        title={m.diary_title()}
        subtitle={date === null ? undefined : formatDay(date)}
        actions={
          date !== null && (
            <Link to="/nutrition/add" search={{ date, meal: 'snack' }} className={`${primaryButton} min-h-11 gap-2`}>
              <Icon name="add" size={18} />
              {m.diary_add_food()}
            </Link>
          )
        }
      />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {date === null ? (
          <p className="text-muted">{m.foods_loading()}</p>
        ) : (
          <>
            <DayNav date={date} today={today} />
            {/* Keyed by the day, so the select mode and its naming step start over on another day. */}
            <Day key={date} userId={userId} date={date} />
          </>
        )}
      </div>
    </>
  );
}

function DayNav({ date, today }: Readonly<{ date: string; today: string | null }>) {
  const navLink = `${secondaryButton} size-11 p-0`;
  return (
    <nav aria-label={m.diary_day_nav()} className={`${box} flex flex-wrap items-center gap-3 p-3`}>
      <Link
        to="/nutrition"
        search={{ date: addDays(date, -1) }}
        className={navLink}
        aria-label={m.diary_previous_day()}
      >
        <Icon name="chevronLeft" />
      </Link>
      <h2 className="min-w-40 flex-1 text-center text-lead font-bold" aria-live="polite">
        {date === today ? m.diary_today() : formatDay(date)}
      </h2>
      <Link to="/nutrition" search={{ date: addDays(date, 1) }} className={navLink} aria-label={m.diary_next_day()}>
        <Icon name="chevronRight" />
      </Link>
      {date !== today && today !== null && (
        <Link to="/nutrition" search={{ date: today }} className={`${secondaryButton} min-h-11`}>
          {m.diary_today()}
        </Link>
      )}
    </nav>
  );
}

function Day({ userId, date }: Readonly<{ userId: string; date: string }>) {
  const query = useQuery(diaryDayQuery(userId, date));
  const [selection, setSelection] = useState<Selection>(noSelection);
  useAccountGuard([query.data], `/nutrition?date=${date}`);
  if (query.isError) return <LoadError message={m.diary_error()} onRetry={() => void query.refetch()} />;
  if (query.data === 'consent_required') return <ConsentRequired text={m.diary_consent()} />;
  const day = loaded(query.data);
  if (day === undefined) return <p className="text-muted">{m.foods_loading()}</p>;
  return (
    <>
      <Totals userId={userId} date={date} totals={day.totals} />
      <CombineBar userId={userId} date={date} entries={day.entries} selection={selection} onChange={setSelection} />
      {meals.map((meal) => (
        <Meal
          key={meal}
          userId={userId}
          date={date}
          meal={meal}
          entries={day.entries.filter((e) => e.meal === meal)}
          selection={selection}
          onToggle={(id) => setSelection((current) => toggled(current, id))}
        />
      ))}
      {day.entries.some((e) => e.foodSource === 'off') && (
        <small className="text-muted">© Open Food Facts · CC BY-SA 3.0</small>
      )}
      <Water userId={userId} day={day} />
    </>
  );
}

const totalRows = [
  { key: 'energyKcal', label: m.nutrient_energy, format: kcal },
  { key: 'protein', label: m.nutrient_protein, format: grams },
  { key: 'carbohydrate', label: m.nutrient_carbohydrate, format: grams },
  { key: 'fat', label: m.nutrient_fat, format: grams },
] as const;

/**
 * The day's sums against the day's targets, with how much of each is reached; while the targets can't be computed,
 * what is missing for them, with where to add it.
 */
function Totals({ userId, date, totals }: Readonly<{ userId: string; date: string; totals: DiaryTotals }>) {
  const query = useQuery(targetsQuery(userId, date));
  const isToday = useToday() === date;
  const answer = loaded(query.data);
  const target = answer?.target;
  const targets = target === undefined ? undefined : dayTargets(target);
  return (
    <section aria-labelledby="diary-totals" className={`${card} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="diary-totals" className="flex items-center gap-3 text-lead font-bold">
          {target && <EnergyRing value={totals.energyKcal ?? 0} goal={target.totalKcal} />}
          {m.diary_totals()}
        </h2>
        <Link to="/nutrition/goal" className="text-small font-semibold text-primary underline">
          {m.goal_link()}
        </Link>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {totalRows.map(({ key, label, format }) => {
          const goal = targets?.[key];
          const value = totals[key] ?? 0;
          return (
            <div key={key} data-total={key} className="flex flex-col gap-1">
              <dt className="text-small text-muted">{label()}</dt>
              <dd className="font-headline text-lead font-bold tabular-nums">{format(totals[key])}</dd>
              {goal !== undefined && (
                <dd className="flex flex-col gap-1 text-small text-muted">
                  {m.diary_of_target({ target: format(goal) })}
                  {/* A zero target (carbs and fat when protein is capped) has no share to show; the text says it. */}
                  {goal > 0 && (
                    <progress
                      className="h-1.5 w-full appearance-none overflow-hidden rounded-full bg-surface-strong [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-strong [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
                      max={goal}
                      value={Math.min(value, goal)}
                      aria-label={m.diary_target_progress({
                        nutrient: label(),
                        percent: Math.round((value / goal) * 100),
                      })}
                    />
                  )}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
      {target !== undefined && answer?.activeEnergy !== undefined && (
        <>
          <p className="text-small text-muted">
            {target.restingKcal === undefined
              ? m.targets_basal({ rest: kcal(target.bmrKcal) })
              : m.targets_resting({ rest: kcal(target.restingKcal) })}
          </p>
          <MeasuredActivity active={answer.activeEnergy} isToday={isToday} />
        </>
      )}
      {target !== undefined && <MedicationAdjustment kcal={target.medicationKcal} />}
      {target?.proteinCapped === true && <p className="text-small text-warning">{m.goal_protein_capped()}</p>}
      {target !== undefined && <TargetBreakdown target={target} share={answer?.activeEnergy?.share} />}
      {answer !== undefined && target === undefined && <MissingInputs missing={answer.missing} />}
      {query.isError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-small">
          <p className="text-danger">{m.diary_targets_error()}</p>
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1 font-semibold hover:bg-surface-muted"
            onClick={() => void query.refetch()}
          >
            {m.endurance_retry()}
          </button>
        </div>
      )}
    </section>
  );
}

/** "150 g" or "2 × 1 slice (90 g)"; a quick-add has no amount. */
function amountText(entry: DiaryEntry) {
  if (entry.amount === null || entry.amount === undefined) return undefined;
  const unit = entry.amountUnit ?? 'g';
  const base = `${formatAmount(entry.amount, unit)} ${unit}`;
  if (entry.servingUnit === null || entry.servingUnit === undefined || entry.servingCount == null) return base;
  return `${formatServingCount(entry.servingCount)} × ${servingName[entry.servingUnit]()} (${base})`;
}

function Meal({
  userId,
  date,
  meal,
  entries,
  selection,
  onToggle,
}: Readonly<{
  userId: string;
  date: string;
  meal: DiaryMeal;
  entries: readonly DiaryEntry[];
  selection: Selection;
  onToggle: (id: string) => void;
}>) {
  const id = `meal-${meal}`;
  const sum = entries.reduce((total, e) => total + (e.nutrients.energyKcal ?? 0), 0);
  return (
    <section aria-labelledby={id} className={card}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-lead font-bold">
          {mealName[meal]()}
        </h2>
        <div className="flex items-center gap-3">
          {entries.length > 0 && <span className="text-small text-muted tabular-nums">{kcal(sum)}</span>}
          <Link
            to="/nutrition/add"
            search={{ date, meal }}
            className={`${secondaryButton} min-h-11 gap-1`}
            aria-label={m.diary_add_to_meal({ meal: mealName[meal]() })}
          >
            <Icon name="add" size={18} />
            {m.diary_add()}
          </Link>
        </div>
      </div>
      {entries.length === 0 ? (
        <p className="text-small text-muted">{m.diary_meal_empty()}</p>
      ) : (
        <ul className="divide-y divide-border">
          {entries.map((entry) => (
            <EntryRow
              key={entry.id}
              userId={userId}
              date={date}
              entry={entry}
              selection={selection}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function EntryRow({
  userId,
  date,
  entry,
  selection,
  onToggle,
}: Readonly<{
  userId: string;
  date: string;
  entry: DiaryEntry;
  selection: Selection;
  onToggle: (id: string) => void;
}>) {
  const write = useWrite(['diary', userId], `/nutrition?date=${date}`);
  const [state, setState] = useState<Status>('idle');
  const name = entry.name ?? m.diary_quick_add();
  const amount = amountText(entry);
  async function remove() {
    setState('pending');
    const result = await write(removeEntry({ data: { userId, id: entry.id, version: entry.version } }));
    setState(result.ok || result.error === 'not_found' ? 'idle' : { error: writeErrorText(result.error) });
  }
  return (
    <li className="flex flex-wrap items-center gap-3 py-2" data-entry={entry.id}>
      {selection.active && (
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-primary"
          aria-label={m.diary_combine_pick({ name })}
          checked={selection.ids.has(entry.id)}
          disabled={!canCombine(entry) || selection.naming}
          onChange={() => onToggle(entry.id)}
        />
      )}
      <EntryPicture userId={userId} entry={entry} />
      <Link
        to="/nutrition/entries/$entryId"
        params={{ entryId: entry.id }}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center hover:underline"
      >
        <span className="truncate font-semibold">{name}</span>
        {amount !== undefined && <span className="truncate text-small text-muted">{amount}</span>}
      </Link>
      <span className="shrink-0 tabular-nums">{kcal(entry.nutrients.energyKcal ?? null)}</span>
      <button
        type="button"
        className={`${secondaryButton} size-11 p-0`}
        aria-label={m.diary_delete_entry({ name })}
        disabled={state === 'pending' || selection.active}
        onClick={() => void remove()}
      >
        <Icon name="delete" size={18} />
      </button>
      {typeof state === 'object' && (
        <p role="alert" className="w-full text-small text-danger">
          {state.error}
        </p>
      )}
    </li>
  );
}

const waterSteps = [250, 500] as const;

function Water({ userId, day }: Readonly<{ userId: string; day: DiaryDay }>) {
  const write = useWrite(['diary', userId], `/nutrition?date=${day.date}`);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  async function run(call: Promise<Outcome<true>>) {
    setPending(true);
    const result = await write(call);
    setPending(false);
    setError(result.ok ? undefined : writeErrorText(result.error));
  }
  const add = (amountMl: number) => void run(addWater({ data: { userId, water: { date: day.date, amountMl } } }));
  const target = usePreferences(userId)?.waterMl ?? 0;
  const last = day.water.at(-1);
  return (
    <section aria-labelledby="diary-water" className={card}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="diary-water" className="flex items-center gap-2 text-lead font-bold">
          <Icon name="waterDrop" />
          {m.diary_water()}
        </h2>
        <span className="font-headline text-lead font-bold tabular-nums" data-water-total>
          {m.diary_ml({ ml: formatAmount(day.waterMl, 'kcal') })}
          {target > 0 && <> / {m.diary_ml({ ml: formatAmount(target, 'kcal') })}</>}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {waterSteps.map((ml) => (
          <button
            key={ml}
            type="button"
            className={`${secondaryButton} min-h-11`}
            disabled={pending}
            onClick={() => add(ml)}
          >
            {m.diary_water_add({ ml })}
          </button>
        ))}
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get('ml'));
            if (value > 0 && value <= 5000) {
              add(value);
              event.currentTarget.reset();
            }
          }}
        >
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.diary_water_amount()}
            <input
              name="ml"
              type="number"
              min={1}
              max={5000}
              step={1}
              inputMode="numeric"
              className={`${controlClass} w-28`}
            />
          </label>
          <button type="submit" className={`${secondaryButton} min-h-11`} disabled={pending}>
            {m.diary_add()}
          </button>
        </form>
        {last !== undefined && (
          <button
            type="button"
            className={`${secondaryButton} min-h-11`}
            disabled={pending}
            onClick={() => void run(removeWater({ data: { userId, id: last.id, version: last.version } }))}
          >
            {m.diary_water_undo({ ml: formatAmount(last.amountMl, 'kcal') })}
          </button>
        )}
      </div>
      {error !== undefined && (
        <p role="alert" className="mt-2 text-small text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
