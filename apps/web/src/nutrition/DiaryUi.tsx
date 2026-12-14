import type { DiaryMeal, FoodSummary } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useSyncExternalStore } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { controlClass, secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { localDay, QUICK_SERVING_COUNTS } from './diary';
import { FoodPicture } from './FoodPicture';
import { foodSearchQuery } from './queries';
import { Attributions, formatAmount, kcalPer100 } from './ui';

export const mealName: Readonly<Record<DiaryMeal, () => string>> = {
  breakfast: m.diary_meal_breakfast,
  lunch: m.diary_meal_lunch,
  dinner: m.diary_meal_dinner,
  snack: m.diary_meal_snack,
};

const tab =
  'flex min-h-11 items-center rounded-md border border-transparent px-4 font-semibold text-muted hover:bg-surface-strong hover:text-text';

/** The nutrition section's pages. */
export function NutritionTabs() {
  return (
    <nav aria-label={m.nutrition_tabs()} className="mx-auto mb-4 flex w-full max-w-4xl flex-wrap gap-2">
      {(
        [
          ['/nutrition', m.diary_title()],
          ['/nutrition/foods', m.foods_title()],
          ['/nutrition/custom-foods', m.custom_foods_title()],
          ['/nutrition/recipes', m.recipes_title()],
          ['/nutrition/weight', m.weight_title()],
          ['/nutrition/goal', m.goal_title()],
        ] as const
      ).map(([to, label]) => (
        <Link
          key={to}
          to={to}
          activeOptions={{ exact: to === '/nutrition', includeSearch: false }}
          className={tab}
          activeProps={{ className: 'border-border! bg-surface! text-primary!', 'aria-current': 'page' }}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

export { ConsentRequired } from '../consent/ConsentRequired';

const noSubscription = () => () => {};

/**
 * Today in the browser's time zone; null in the server render and until hydration, since the server can't know the
 * user's day.
 */
export const useToday = () =>
  useSyncExternalStore(
    noSubscription,
    () => localDay(),
    () => null,
  );

/** The browser's IANA time zone. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A day as "Monday, 7 December 2026" in the page's language. */
export const formatDay = (day: string, style: 'long' | 'short' = 'long') =>
  new Intl.DateTimeFormat(getLocale(), {
    timeZone: 'UTC',
    ...(style === 'long'
      ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
      : { day: 'numeric', month: 'short' }),
  }).format(new Date(`${day}T00:00:00Z`));

export const kcal = (value: number | null) => m.diary_kcal({ kcal: formatAmount(value ?? 0, 'kcal') });
export const grams = (value: number | null) => `${formatAmount(value ?? 0, 'g')} g`;

/** The catalog search form (task 3.2): `q` in the URL; the caller decides what a submit does. */
export function FoodSearchForm({ q, onSearch }: Readonly<{ q: string | undefined; onSearch: (q: string) => void }>) {
  return (
    <form
      key={q ?? ''}
      role="search"
      aria-label={m.foods_search_label()}
      className={`${box} flex flex-wrap items-end gap-3 p-4`}
      onSubmit={(event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get('q');
        onSearch(typeof value === 'string' ? value.trim().slice(0, 100) : '');
      }}
    >
      <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
        {m.foods_search()}
        <input type="search" name="q" defaultValue={q ?? ''} className={controlClass} />
      </label>
      <button type="submit" className={`${secondaryButton} h-11`}>
        {m.foods_search_submit()}
      </button>
    </form>
  );
}

/** The search's hits with the datasets' attribution; `row` renders one hit's link around `content`. */
export function FoodResults({
  userId,
  q,
  redirectTo,
  row,
}: Readonly<{
  userId: string;
  q: string;
  redirectTo: string;
  row: (food: FoodSummary, content: ReactNode) => ReactNode;
}>) {
  const query = useQuery(foodSearchQuery(userId, getLocale(), q));
  useAccountGuard([query.data], redirectTo);
  if (query.isError) return <LoadError message={m.foods_error()} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.foods_loading()}</p>;
  const result = typeof query.data === 'object' && query.data !== null ? query.data : undefined;
  const items = result?.items ?? [];
  return (
    <section aria-label={m.foods_list_label()} className="flex flex-col gap-3">
      {items.length === 0 ? (
        <p className={`${box} p-4 text-muted`}>{m.foods_empty()}</p>
      ) : (
        <ul className={`${box} divide-y divide-border`}>
          {items.map((food) => (
            <li key={`${food.source}:${food.ref}`}>
              {row(
                food,
                <>
                  <FoodPicture name={food.name} imageUrl={food.imageUrl} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="line-clamp-2 font-semibold">{food.name}</span>
                    {food.designation && <span className="line-clamp-2 text-small">{food.designation}</span>}
                    <span className="text-small text-muted">
                      {[food.source === 'bls' ? 'BLS' : (food.brand ?? 'Open Food Facts'), food.quantity]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {food.energyKcal !== null && (
                    <span className="max-w-28 text-right text-small text-muted">
                      {kcalPer100(food.energyKcal, food.basis)}
                    </span>
                  )}
                </>,
              )}
            </li>
          ))}
        </ul>
      )}
      {items.some((food) => food.imageUrl) && <small className="text-muted">© Open Food Facts · CC BY-SA 3.0</small>}
      <Attributions attributions={result?.attributions ?? []} />
    </section>
  );
}

export const rowLink = 'flex min-h-14 items-center justify-between gap-4 px-4 py-2 hover:bg-surface-muted';

/** Quick-pick serving count buttons (`¼`, `½`, `1`, `2`, `3`) shown whenever a serving unit is active. */
export function ServingQuickPicks({
  current,
  onSelect,
}: Readonly<{ current: number | undefined; onSelect: (value: number) => void }>) {
  return (
    <div role="group" aria-label={m.diary_quick_servings()} className="flex flex-wrap gap-2">
      {QUICK_SERVING_COUNTS.map((preset) => {
        const active = current !== undefined && Math.abs(current - preset.value) < 1e-6;
        return (
          <button
            key={preset.label}
            type="button"
            aria-pressed={active}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border bg-surface px-3 font-semibold tabular-nums hover:bg-surface-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-on-primary"
            onClick={() => onSelect(preset.value)}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
}

/** What a failed write tells the user. */
export const writeErrorText = (error: string) =>
  error === 'consent_required'
    ? m.diary_consent_write()
    : error === 'conflict'
      ? m.diary_conflict()
      : error === 'invalid'
        ? m.diary_invalid()
        : error === 'exceeds_remainder'
          ? m.dish_exceeds_remainder()
          : m.diary_save_error();
