import { FoodPicture } from '../nutrition/FoodPicture';
import type { DiaryMeal, DiaryRecent, FavouriteFood } from '@enduva/api-client';
import { DiaryFoodSource, DiaryMeal as DiaryMealSchema } from '@enduva/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { BarcodeTextSearch } from '../nutrition/BarcodeTextSearch';
import {
  defaultPortion,
  formatQuantityInput,
  fromCatalog,
  fromCustom,
  isDay,
  type LoggableFood,
  meals,
  parseQuantity,
  type Portion,
  portionAmount,
  snapshot,
} from '../nutrition/diary';
import { addEntry, addFavourite, removeFavourite } from '../nutrition/diary.functions';
import { formatDay, grams, kcal, mealName, ServingQuickPicks, useToday, writeErrorText } from '../nutrition/DiaryUi';
import { customFoodsQuery, diaryLastLoggedQuery, favouritesQuery, foodQuery, loaded } from '../nutrition/queries';
import { Attributions, formatAmount, kcalPer100, servingName } from '../nutrition/ui';
import { WholePackageButton } from '../nutrition/WholePackageButton';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

interface LogSearch {
  readonly date?: string;
  readonly meal?: DiaryMeal;
  readonly via?: 'barcode';
}

export const Route = createFileRoute('/nutrition/log/$source/$ref')({
  validateSearch: (search: Record<string, unknown>): LogSearch => {
    const meal = DiaryMealSchema.safeParse(search['meal']);
    return {
      ...(isDay(search['date']) && { date: search['date'] }),
      ...(meal.success && { meal: meal.data }),
      ...(search['via'] === 'barcode' && { via: 'barcode' as const }),
    };
  },
  head: () => ({ meta: [{ title: `${m.diary_log_title()} · ${m.meta_title()}` }] }),
  component: LogPage,
});

/** Logs one food: a catalog food (an OFF ref is a barcode) or a custom food, by grams or servings. */
function LogPage() {
  const { userId } = Route.useRouteContext();
  const params = Route.useParams();
  const search = Route.useSearch();
  const today = useToday();
  const date = search.date ?? today;
  const meal = search.meal ?? 'snack';
  const source = DiaryFoodSource.safeParse(params.source);
  const isCustom = source.data === 'custom';
  const catalog = useQuery({
    ...foodQuery(userId, getLocale(), source.data === 'off' ? 'off' : 'bls', params.ref),
    enabled: source.success && !isCustom,
  });
  const custom = useQuery({ ...customFoodsQuery(userId), enabled: isCustom });
  const redirectTo = `/nutrition/log/${params.source}/${params.ref}`;
  useAccountGuard([catalog.data, custom.data], redirectTo);
  const back = (
    <Link
      to="/nutrition/add"
      search={{ ...(date !== null && { date }), meal }}
      className={`${secondaryButton} min-h-11 gap-2`}
    >
      <Icon name="arrowBack" size={18} />
      {m.diary_back_to_add()}
    </Link>
  );
  const customFood = loaded(custom.data)?.items.find((f) => f.id === params.ref);
  const catalogFood = loaded(catalog.data);
  const food = isCustom ? customFood && fromCustom(customFood) : catalogFood && fromCatalog(catalogFood);
  const lastLoggedSource = food?.source ?? (source.success ? source.data : 'bls');
  const lastLoggedRef = food?.ref ?? params.ref;
  const lastLoggedQuery = useQuery({
    ...diaryLastLoggedQuery(userId, lastLoggedSource, lastLoggedRef),
    enabled: food !== undefined || (source.success && params.ref.length >= 1 && params.ref.length <= 64),
  });
  const missing =
    !source.success ||
    (isCustom ? custom.data !== undefined && customFood === undefined : catalog.data === 'not_found');
  if (missing) {
    return (
      <>
        <PageHeader id="log-title" title={m.diary_log_title()} actions={back} />
        <div className={`${box} mx-auto flex w-full max-w-4xl flex-col items-start gap-3 p-4`}>
          <p className="text-muted">{source.data === 'off' ? m.food_barcode_not_found() : m.food_not_found()}</p>
          {source.data === 'off' && date !== null && <BarcodeTextSearch barcode={params.ref} log={{ date, meal }} />}
        </div>
      </>
    );
  }
  if (catalog.isError || custom.isError)
    return <LoadError message={m.food_error()} onRetry={() => void (isCustom ? custom : catalog).refetch()} />;
  if (food === undefined || date === null || lastLoggedQuery.isPending)
    return <p className="text-muted">{m.foods_loading()}</p>;
  const lastLogged = loaded(lastLoggedQuery.data)?.items[0];
  return (
    <>
      <PageHeader
        id="log-title"
        title={food.name}
        subtitle={[
          food.brand ?? (food.source === 'bls' ? 'BLS' : null),
          food.quantity,
          food.nutrients.energyKcal != null ? kcalPer100(food.nutrients.energyKcal, food.basis) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={back}
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <div className="flex items-center gap-4">
          <FoodPicture name={food.name} imageUrl={food.imageUrl} large />
          <div>
            {food.designation && <p className="font-semibold">{food.designation}</p>}
            {food.imageUrl && <span className="text-small text-muted">© Open Food Facts · CC BY-SA 3.0</span>}
          </div>
        </div>
        {source.data === 'off' && (
          <p className="text-small">
            <BarcodeTextSearch barcode={params.ref} log={{ date, meal }} />
          </p>
        )}
        <LogForm
          key={`${food.source}:${food.ref}`}
          userId={userId}
          food={food}
          lastLogged={lastLogged}
          date={date}
          meal={meal}
          via={search.via}
          redirectTo={redirectTo}
        />
        <FavouriteToggle userId={userId} food={food} redirectTo={redirectTo} />
        {catalogFood !== undefined && !isCustom && <Attributions attributions={[catalogFood.attribution]} />}
      </div>
    </>
  );
}

function LogForm({
  userId,
  food,
  lastLogged,
  date,
  meal: initialMeal,
  via,
  redirectTo,
}: Readonly<{
  userId: string;
  food: LoggableFood;
  lastLogged: DiaryRecent | undefined;
  date: string;
  meal: DiaryMeal;
  via: 'barcode' | undefined;
  redirectTo: string;
}>) {
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [meal, setMeal] = useState(initialMeal);
  const [initial] = useState(() => defaultPortion(food, lastLogged));
  const [unit, setUnit] = useState<Portion['unit']>(initial.unit);
  const [quantity, setQuantity] = useState(() =>
    formatQuantityInput(initial.unit === 'base' ? initial.amount : initial.count),
  );
  const [state, setState] = useState<Status>('idle');
  const count = parseQuantity(quantity);
  const portion: Portion | undefined =
    count === undefined ? undefined : unit === 'base' ? { unit, amount: count } : { unit, count };
  const amount = portion === undefined ? undefined : portionAmount(food, portion);
  const valid =
    count !== undefined && amount !== undefined && amount > 0 && amount <= 10_000 && (unit === 'base' || count <= 100);
  const nutrients = valid ? snapshot(food.nutrients, amount) : undefined;
  const today = useToday();
  async function submit() {
    if (!valid || count === undefined || nutrients === undefined) return setState({ error: m.diary_amount_invalid() });
    setState('pending');
    const result = await write(
      addEntry({
        data: {
          userId,
          entry: {
            date,
            meal,
            foodSource: food.source,
            foodRef: food.ref,
            name: food.name.slice(0, 200),
            amount,
            amountUnit: food.basis,
            servingUnit: unit === 'base' ? null : unit,
            servingCount: unit === 'base' ? null : count,
            nutrients,
            source: via === 'barcode' ? 'barcode' : 'manual',
          },
        },
      }),
    );
    if (result.ok) return void navigate({ to: '/nutrition', search: { date } });
    setState({ error: writeErrorText(result.error) });
  }
  return (
    <section aria-labelledby="log-form-title" className={card}>
      <h2 id="log-form-title" className="mb-3 text-lead font-bold">
        {m.diary_log_to({ day: date === today ? m.diary_today() : formatDay(date) })}
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.diary_meal()}
            <select value={meal} className={selectControl} onChange={(e) => setMeal(e.target.value as DiaryMeal)}>
              {meals.map((value) => (
                <option key={value} value={value}>
                  {mealName[value]()}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.diary_quantity()}
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              required
              value={quantity}
              className={controlClass}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.diary_unit()}
            <select
              value={unit}
              className={selectControl}
              onChange={(e) => {
                const next = e.target.value as Portion['unit'];
                setUnit(next);
                setQuantity(next === 'base' ? '100' : '1');
              }}
            >
              {food.servings.map((serving) => (
                <option key={serving.unit} value={serving.unit}>
                  {`${servingName[serving.unit]()} (${formatAmount(serving.grams, 'g')} ${food.basis})`}
                </option>
              ))}
              <option value="base">{food.basis === 'ml' ? m.diary_unit_ml() : m.diary_unit_g()}</option>
            </select>
          </label>
        </div>
        <WholePackageButton
          food={food}
          unit={unit}
          count={count}
          onSelect={() => {
            setUnit('package');
            setQuantity('1');
          }}
        />
        {unit !== 'base' && (
          <ServingQuickPicks current={count} onSelect={(value) => setQuantity(formatQuantityInput(value))} />
        )}
        <dl aria-live="polite" className="grid grid-cols-2 gap-3 rounded-md bg-surface-muted p-3 sm:grid-cols-5">
          <div>
            <dt className="text-small text-muted">{m.diary_amount()}</dt>
            <dd className="font-semibold tabular-nums">{valid ? `${formatAmount(amount, 'g')} ${food.basis}` : '–'}</dd>
          </div>
          {(
            [
              ['energyKcal', m.nutrient_energy, kcal],
              ['protein', m.nutrient_protein, grams],
              ['carbohydrate', m.nutrient_carbohydrate, grams],
              ['fat', m.nutrient_fat, grams],
            ] as const
          ).map(([key, label, format]) => (
            <div key={key}>
              <dt className="text-small text-muted">{label()}</dt>
              <dd className="font-semibold tabular-nums">
                {nutrients === undefined || nutrients[key] === null ? '–' : format(nutrients[key])}
              </dd>
            </div>
          ))}
        </dl>
        {typeof state === 'object' && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
        <div>
          <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
            {m.diary_log_submit()}
          </button>
        </div>
      </form>
    </section>
  );
}

/** Marks the food as a favourite, or unmarks it. */
function FavouriteToggle({
  userId,
  food,
  redirectTo,
}: Readonly<{ userId: string; food: LoggableFood; redirectTo: string }>) {
  const query = useQuery(favouritesQuery(userId));
  const write = useWrite(['diary', userId], redirectTo);
  const [state, setState] = useState<Status>('idle');
  const items = loaded(query.data)?.items;
  if (items === undefined) return null;
  const favourite: FavouriteFood | undefined = items.find(
    (f) => f.foodSource === food.source && f.foodRef === food.ref,
  );
  async function toggle() {
    setState('pending');
    const result = await write(
      favourite === undefined
        ? addFavourite({
            data: { userId, favourite: { foodSource: food.source, foodRef: food.ref, name: food.name.slice(0, 200) } },
          })
        : removeFavourite({ data: { userId, id: favourite.id, version: favourite.version } }),
    );
    setState(result.ok ? 'idle' : { error: writeErrorText(result.error) });
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        className={`${secondaryButton} min-h-11 gap-2`}
        aria-pressed={favourite !== undefined}
        disabled={state === 'pending'}
        onClick={() => void toggle()}
      >
        <Icon name="star" filled={favourite !== undefined} size={18} />
        {m.diary_favourite()}
      </button>
      {typeof state === 'object' && (
        <p role="alert" className="text-small text-danger">
          {state.error}
        </p>
      )}
    </div>
  );
}
