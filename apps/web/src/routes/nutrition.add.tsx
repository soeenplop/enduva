import { FoodPicture } from '../nutrition/FoodPicture';
import type { DiaryMeal, DiaryRecent } from '@enduva/api-client';
import { DiaryMeal as DiaryMealSchema } from '@enduva/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { isDay, meals } from '../nutrition/diary';
import { addEntry } from '../nutrition/diary.functions';
import {
  ConsentRequired,
  FoodResults,
  FoodSearchForm,
  formatDay,
  kcal,
  mealName,
  rowLink,
  useToday,
  writeErrorText,
} from '../nutrition/DiaryUi';
import { Leftovers } from '../nutrition/Dishes';
import { isGtin } from '../nutrition/gtin';
import { customFoodsQuery, diaryRecentsQuery, favouritesQuery, loaded, recipesQuery } from '../nutrition/queries';
import { formatAmount } from '../nutrition/ui';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';

export interface AddSearch {
  readonly date?: string;
  readonly meal?: DiaryMeal;
  readonly q?: string;
}

export const validateAddSearch = (search: Record<string, unknown>): AddSearch => {
  const q = typeof search['q'] === 'string' ? search['q'].trim().slice(0, 100) : '';
  const meal = DiaryMealSchema.safeParse(search['meal']);
  return {
    ...(isDay(search['date']) && { date: search['date'] }),
    ...(meal.success && { meal: meal.data }),
    ...(q !== '' && { q }),
  };
};

export const Route = createFileRoute('/nutrition/add')({
  validateSearch: validateAddSearch,
  head: () => ({ meta: [{ title: `${m.diary_add_food()} · ${m.meta_title()}` }] }),
  component: AddPage,
});

/** Adding to the diary (task 3.6): search the catalog or a barcode, pick a recent, favourite or custom food, or quick-add. */
function AddPage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const today = useToday();
  const date = search.date ?? today;
  const meal = search.meal ?? 'snack';
  const navigate = useNavigate();
  const redirectTo = `/nutrition/add?${new URLSearchParams({ ...search }).toString()}`;
  if (date === null) return <p className="text-muted">{m.foods_loading()}</p>;
  const target = { date, meal };
  return (
    <>
      <PageHeader
        id="add-title"
        title={m.diary_add_food()}
        subtitle={`${mealName[meal]()} · ${formatDay(date)}`}
        actions={
          <Link to="/nutrition" search={{ date }} className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.diary_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <MealPicker
          meal={meal}
          onChange={(next) => void navigate({ to: '/nutrition/add', search: { ...search, meal: next }, replace: true })}
        />
        <FoodSearchForm
          q={search.q}
          onSearch={(q) => {
            if (isGtin(q)) {
              void navigate({
                to: '/nutrition/log/$source/$ref',
                params: { source: 'off', ref: q },
                search: { ...target, via: 'barcode' },
              });
              return;
            }
            void navigate({ to: '/nutrition/add', search: validateAddSearch({ ...search, q }), replace: true });
          }}
        />
        {search.q === undefined ? (
          <>
            <p className="text-muted">{m.foods_hint()}</p>
            <Link
              to="/nutrition/recognize"
              search={target}
              className={`${box} flex flex-col gap-1 p-4 hover:bg-surface-muted`}
            >
              <span className="flex items-center gap-2 font-semibold text-primary">
                <Icon name="uploadFile" size={18} />
                {m.recognition_entry()}
              </span>
              <span className="text-small text-muted">{m.recognition_entry_text()}</span>
            </Link>
            <Leftovers userId={userId} target={target} redirectTo={redirectTo} />
            <Recipes userId={userId} target={target} redirectTo={redirectTo} />
            <Recents userId={userId} date={date} meal={meal} redirectTo={redirectTo} />
            <Favourites userId={userId} target={target} redirectTo={redirectTo} />
            <CustomFoods userId={userId} target={target} redirectTo={redirectTo} />
            <QuickAdd userId={userId} date={date} meal={meal} redirectTo={redirectTo} />
          </>
        ) : (
          <FoodResults
            userId={userId}
            q={search.q}
            redirectTo={redirectTo}
            row={(food, content) => (
              <Link
                to="/nutrition/log/$source/$ref"
                params={{ source: food.source, ref: food.ref }}
                search={target}
                className={rowLink}
              >
                {content}
              </Link>
            )}
          />
        )}
      </div>
    </>
  );
}

function MealPicker({ meal, onChange }: Readonly<{ meal: DiaryMeal; onChange: (meal: DiaryMeal) => void }>) {
  return (
    <div className="max-w-xs">
      <Field
        label={m.diary_meal()}
        control={(id) => (
          <select
            id={id}
            value={meal}
            className={selectControl}
            onChange={(event) => onChange(event.target.value as DiaryMeal)}
          >
            {meals.map((value) => (
              <option key={value} value={value}>
                {mealName[value]()}
              </option>
            ))}
          </select>
        )}
      />
    </div>
  );
}

function ListSection({ id, title, children }: Readonly<{ id: string; title: string; children: ReactNode }>) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-lead font-bold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Foods logged before, as last logged; "log again" takes the same amount and snapshot. */
function Recents({
  userId,
  date,
  meal,
  redirectTo,
}: Readonly<{ userId: string; date: string; meal: DiaryMeal; redirectTo: string }>) {
  const query = useQuery(diaryRecentsQuery(userId));
  useAccountGuard([query.data], redirectTo);
  if (query.data === 'consent_required') return <ConsentRequired text={m.diary_consent()} />;
  if (query.isError) return <LoadError message={m.diary_recents_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined || items.length === 0) return null;
  return (
    <ListSection id="add-recents" title={m.diary_recents()}>
      <ul className={`${box} divide-y divide-border`}>
        {items.map((recent) => (
          <RecentRow
            key={`${recent.foodSource}:${recent.foodRef}`}
            userId={userId}
            recent={recent}
            date={date}
            meal={meal}
            redirectTo={redirectTo}
          />
        ))}
      </ul>
    </ListSection>
  );
}

function RecentRow({
  userId,
  recent,
  date,
  meal,
  redirectTo,
}: Readonly<{ userId: string; recent: DiaryRecent; date: string; meal: DiaryMeal; redirectTo: string }>) {
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const [state, setState] = useState<Status>('idle');
  async function logAgain() {
    setState('pending');
    const result = await write(
      addEntry({
        data: {
          userId,
          entry: {
            date,
            meal,
            foodSource: recent.foodSource,
            foodRef: recent.foodRef,
            name: recent.name,
            amount: recent.amount,
            amountUnit: recent.amountUnit,
            servingUnit: recent.servingUnit,
            servingCount: recent.servingCount,
            nutrients: recent.nutrients,
            source: 'manual',
          },
        },
      }),
    );
    if (result.ok) return void navigate({ to: '/nutrition', search: { date } });
    setState({ error: writeErrorText(result.error) });
  }
  return (
    <li className="flex flex-wrap items-center gap-3 pr-3">
      <Link
        to="/nutrition/log/$source/$ref"
        params={{ source: recent.foodSource, ref: recent.foodRef }}
        search={{ date, meal }}
        className={`${rowLink} min-w-0 flex-1`}
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{recent.name}</span>
          <span className="truncate text-small text-muted">
            {`${formatAmount(recent.amount, recent.amountUnit)} ${recent.amountUnit} · ${kcal(recent.nutrients.energyKcal ?? null)}`}
          </span>
        </span>
      </Link>
      <button
        type="button"
        className={`${secondaryButton} min-h-11`}
        disabled={state === 'pending'}
        aria-label={m.diary_log_again_named({ name: recent.name })}
        onClick={() => void logAgain()}
      >
        {m.diary_log_again()}
      </button>
      {typeof state === 'object' && (
        <p role="alert" className="w-full px-4 pb-2 text-small text-danger">
          {state.error}
        </p>
      )}
    </li>
  );
}

function Favourites({
  userId,
  target,
  redirectTo,
}: Readonly<{ userId: string; target: { date: string; meal: DiaryMeal }; redirectTo: string }>) {
  const query = useQuery(favouritesQuery(userId));
  useAccountGuard([query.data], redirectTo);
  if (query.isError) return <LoadError message={m.diary_favourites_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined || items.length === 0) return null;
  return (
    <ListSection id="add-favourites" title={m.diary_favourites()}>
      <ul className={`${box} divide-y divide-border`}>
        {items.map((favourite) => (
          <li key={favourite.id}>
            <Link
              to="/nutrition/log/$source/$ref"
              params={{ source: favourite.foodSource, ref: favourite.foodRef }}
              search={target}
              className={rowLink}
            >
              <span className="flex items-center gap-2 truncate font-semibold">
                <Icon name="star" filled size={18} />
                {favourite.name}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </ListSection>
  );
}

/** The user's recipes (task 3.9): cooking one makes a dish to log a portion of; or a dish without a recipe. */
function Recipes({
  userId,
  target,
  redirectTo,
}: Readonly<{ userId: string; target: { date: string; meal: DiaryMeal }; redirectTo: string }>) {
  const query = useQuery(recipesQuery(userId));
  useAccountGuard([query.data], redirectTo);
  if (query.isError) return <LoadError message={m.recipes_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined) return null;
  return (
    <ListSection id="add-recipes" title={m.recipes_title()}>
      <ul className={`${box} divide-y divide-border`}>
        {items.map((recipe) => (
          <li key={recipe.id}>
            <Link
              to="/nutrition/recipes/$recipeId"
              params={{ recipeId: recipe.id }}
              search={target}
              className={rowLink}
            >
              <span className="truncate font-semibold">{recipe.name}</span>
              <span className="shrink-0 text-small text-muted">{m.recipe_cook()}</span>
            </Link>
          </li>
        ))}
        <li>
          <Link to="/nutrition/dishes/new" search={target} className={rowLink}>
            <span className="flex items-center gap-2 font-semibold text-primary">
              <Icon name="add" size={18} />
              {m.dish_new()}
            </span>
          </Link>
        </li>
      </ul>
    </ListSection>
  );
}

function CustomFoods({
  userId,
  target,
  redirectTo,
}: Readonly<{ userId: string; target: { date: string; meal: DiaryMeal }; redirectTo: string }>) {
  const query = useQuery(customFoodsQuery(userId));
  useAccountGuard([query.data], redirectTo);
  if (query.isError) return <LoadError message={m.custom_foods_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined || items.length === 0) return null;
  return (
    <ListSection id="add-custom" title={m.custom_foods_title()}>
      <ul className={`${box} divide-y divide-border`}>
        {items.map((food) => (
          <li key={food.id}>
            <Link
              to="/nutrition/log/$source/$ref"
              params={{ source: 'custom', ref: food.id }}
              search={target}
              className={rowLink}
            >
              <FoodPicture name={food.name} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="line-clamp-2 font-semibold">{food.name}</span>
                <span className="text-small text-muted">
                  {[food.brand, '100 ' + food.basis].filter(Boolean).join(' · ')}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </ListSection>
  );
}

/** A number field's value, or null when empty; NaN when it isn't a number. */
const optionalNumber = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value !== 'string' || value.trim() === '' ? null : Number(value.replace(',', '.'));
};

/** Calories and macros without a food. */
function QuickAdd({
  userId,
  date,
  meal,
  redirectTo,
}: Readonly<{ userId: string; date: string; meal: DiaryMeal; redirectTo: string }>) {
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [state, setState] = useState<Status>('idle');
  async function submit(form: FormData) {
    const energyKcal = optionalNumber(form, 'kcal');
    const macros = {
      protein: optionalNumber(form, 'protein'),
      carbohydrate: optionalNumber(form, 'carbs'),
      fat: optionalNumber(form, 'fat'),
    };
    const values = [energyKcal, ...Object.values(macros)];
    if (energyKcal === null || values.some((v) => v !== null && (!Number.isFinite(v) || v < 0)))
      return setState({ error: m.diary_quick_add_invalid() });
    const label = form.get('name');
    setState('pending');
    const result = await write(
      addEntry({
        data: {
          userId,
          entry: {
            date,
            meal,
            name: typeof label === 'string' && label.trim() !== '' ? label.trim().slice(0, 200) : null,
            nutrients: { energyKcal, ...macros },
            source: 'manual',
          },
        },
      }),
    );
    if (result.ok) return void navigate({ to: '/nutrition', search: { date } });
    setState({ error: writeErrorText(result.error) });
  }
  return (
    <section aria-labelledby="quick-add-title" className={card}>
      <h2 id="quick-add-title" className="mb-1 text-lead font-bold">
        {m.diary_quick_add()}
      </h2>
      <p className="mb-3 text-small text-muted">{m.diary_quick_add_text()}</p>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(new FormData(event.currentTarget));
        }}
      >
        <div className="sm:col-span-2">
          <Field label={m.diary_quick_add_name()} name="name" maxLength={200} />
        </div>
        <Field label={m.diary_kcal_label()} name="kcal" type="number" min={0} max={100000} step="any" required />
        <Field label={m.diary_protein_g()} name="protein" type="number" min={0} max={100000} step="any" />
        <Field label={m.diary_carbs_g()} name="carbs" type="number" min={0} max={100000} step="any" />
        <Field label={m.diary_fat_g()} name="fat" type="number" min={0} max={100000} step="any" />
        {typeof state === 'object' && (
          <p role="alert" className="text-danger sm:col-span-2">
            {state.error}
          </p>
        )}
        <div className="sm:col-span-2">
          <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
            {m.diary_quick_add_submit()}
          </button>
        </div>
      </form>
    </section>
  );
}
