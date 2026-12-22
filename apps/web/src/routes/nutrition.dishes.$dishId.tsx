import type { DiaryMeal, Dish, DishIngredient } from '@enduva/api-client';
import { type DishPortion, hasLeftover, portionAmount, portionFraction, shareToLog } from '@enduva/domain';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { meals, parseQuantity } from '../nutrition/diary';
import { editDish, logPortion, logRest, saveAsRecipe } from '../nutrition/dishes.functions';
import { ConsentRequired, formatDay, kcal, mealName, useToday, writeErrorText } from '../nutrition/DiaryUi';
import {
  fractionLabel,
  fromRows,
  IngredientEditor,
  NutrientSummary,
  parseYield,
  remainderText,
  toRows,
  YieldFields,
  yieldDraft,
} from '../nutrition/Dishes';
import { draftOf, draftRows, toDraft } from '../nutrition/dish-draft';
import { DraftOffer, useDishDraft } from '../nutrition/DraftOffer';
import { dishQuery, loaded } from '../nutrition/queries';
import { formatAmount } from '../nutrition/ui';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { type AddSearch, validateAddSearch } from './nutrition.add';

export const Route = createFileRoute('/nutrition/dishes/$dishId')({
  validateSearch: (search: Record<string, unknown>): Omit<AddSearch, 'q'> => {
    const { q: _q, ...rest } = validateAddSearch(search);
    return rest;
  },
  head: () => ({ meta: [{ title: `${m.dish_log_title()} · ${m.meta_title()}` }] }),
  component: DishPage,
});

/** One dish (task 3.9): log a portion or the rest into a meal, adjusting its ingredients on the way if needed. */
function DishPage() {
  const { userId } = Route.useRouteContext();
  const { dishId } = Route.useParams();
  const search = Route.useSearch();
  const today = useToday();
  const date = search.date ?? today;
  const query = useQuery(dishQuery(userId, dishId));
  const redirectTo = `/nutrition/dishes/${dishId}`;
  useAccountGuard([query.data], redirectTo);
  const dish = loaded(query.data);
  let body;
  if (query.isError) body = <LoadError message={m.dish_error()} onRetry={() => void query.refetch()} />;
  else if (query.data === 'consent_required') body = <ConsentRequired text={m.diary_consent()} />;
  else if (query.data === 'not_found') body = <p className={`${box} p-4 text-muted`}>{m.dish_not_found()}</p>;
  else if (dish === undefined || date === null) body = <p className="text-muted">{m.foods_loading()}</p>;
  else
    body = (
      // Keyed by the dish, not its version: an adjustment saved halfway through a two-step write (adjust, then log or
      // save as a recipe) refetches the dish, and a remount there would drop the pending state and the second write's
      // error. The drafts then match the saved dish, so they read as clean again.
      <DishEditor key={dish.id} userId={userId} dish={dish} date={date} meal={search.meal ?? 'lunch'} />
    );
  return (
    <>
      <PageHeader
        id="dish-title"
        title={dish?.name ?? m.dish_log_title()}
        subtitle={
          dish === undefined
            ? undefined
            : `${m.dish_cooked_on({ day: formatDay(dish.cookedOn) })} · ${remainderText(dish)}`
        }
        actions={
          <Link
            to="/nutrition/add"
            search={{ ...(date !== null && { date }), meal: search.meal ?? 'lunch' }}
            className={`${secondaryButton} min-h-11 gap-2`}
          >
            <Icon name="arrowBack" size={18} />
            {m.diary_back_to_add()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">{body}</div>
    </>
  );
}

type Mode = DishPortion['kind'];
const QUICK_FRACTIONS = [0.25, 1 / 3, 0.5, 0.75, 1] as const;

const sameIngredients = (a: readonly DishIngredient[], b: readonly DishIngredient[]) =>
  JSON.stringify(a) === JSON.stringify(b);

function DishEditor({
  userId,
  dish,
  date,
  meal: initialMeal,
}: Readonly<{ userId: string; dish: Dish; date: string; meal: DiaryMeal }>) {
  const redirectTo = `/nutrition/dishes/${dish.id}`;
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const today = useToday();
  const [meal, setMeal] = useState(initialMeal);
  const [mode, setMode] = useState<Mode>(dish.servings != null ? 'servings' : 'fraction');
  const [quantity, setQuantity] = useState(
    dish.servings != null ? '1' : fractionLabel(Math.min(0.5, dish.remainingFraction)),
  );
  const [rows, setRows] = useState(() => toRows(dish.ingredients));
  const [yieldValue, setYield] = useState(() => yieldDraft(dish.servings, dish.totalGrams));
  const [newName, setNewName] = useState(dish.name);
  const [state, setState] = useState<Status>('idle');
  // Only the adjustments are kept as a draft (#663); the dish's name stays as saved.
  const draft = useDishDraft(
    userId,
    toDraft(`dish:${dish.id}`, dish.name, yieldValue, rows),
    draftOf(`dish:${dish.id}`, dish),
    (saved) => {
      setYield(saved.yield);
      setRows(draftRows(saved));
    },
  );

  const ingredients = fromRows(rows);
  const parsedYield = parseYield(yieldValue);
  const adjusted =
    ingredients === undefined || parsedYield === undefined
      ? undefined
      : { ingredients, servings: parsedYield.servings, totalGrams: parsedYield.totalGrams };
  const dirty =
    adjusted === undefined ||
    !sameIngredients(adjusted.ingredients, dish.ingredients) ||
    adjusted.servings !== (dish.servings ?? null) ||
    adjusted.totalGrams !== (dish.totalGrams ?? null);
  const left = dish.remainingFraction;
  const open = !dish.finished && hasLeftover(left);

  const value = parseQuantity(quantity);
  const portion: DishPortion | undefined = value === undefined ? undefined : { kind: mode, value };
  const asked = adjusted !== undefined && portion !== undefined ? portionFraction(adjusted, portion) : undefined;
  // What the API will log: a share within the slack of the remainder logs exactly the rest, more than it is rejected.
  const fraction = asked === undefined ? undefined : shareToLog(asked, left);
  const preview = adjusted !== undefined && fraction !== undefined ? portionAmount(adjusted, fraction) : undefined;

  /** The adjusted dish saved first, so the portion's snapshot uses it; answers false after showing an error. */
  async function saveAdjustments(extra: Partial<Pick<Dish, 'finished'>> = {}): Promise<boolean> {
    if (adjusted === undefined || adjusted.ingredients.length === 0) {
      setState({ error: m.recipe_invalid() });
      return false;
    }
    const result = await write(
      editDish({
        data: {
          userId,
          id: dish.id,
          version: dish.version,
          dish: {
            recipeId: dish.recipeId ?? null,
            name: dish.name,
            ...adjusted,
            cookedOn: dish.cookedOn,
            finished: dish.finished ?? false,
            ...extra,
          },
        },
      }),
    );
    if (!result.ok) setState({ error: writeErrorText(result.error) });
    else draft.clear();
    return result.ok;
  }

  async function logIt(rest: boolean) {
    if (!rest && (portion === undefined || fraction === undefined))
      return setState({ error: m.dish_portion_invalid() });
    setState('pending');
    if (dirty && !(await saveAdjustments())) return;
    const target = { date, meal };
    const result = await write(
      rest
        ? logRest({ data: { userId, id: dish.id, target } })
        : logPortion({
            data: {
              userId,
              id: dish.id,
              portion: {
                ...target,
                ...(mode === 'fraction'
                  ? { fraction: value }
                  : mode === 'servings'
                    ? { servings: value }
                    : { grams: value }),
              },
            },
          }),
    );
    if (result.ok) return void navigate({ to: '/nutrition', search: { date } });
    setState({ error: writeErrorText(result.error) });
  }

  async function run(action: () => Promise<boolean>) {
    setState('pending');
    if (await action()) setState('idle');
  }

  const toRecipe = (target: 'new' | 'linked') =>
    run(async () => {
      if (dirty && !(await saveAdjustments())) return false;
      const name = newName.trim().slice(0, 200);
      const result = await write(
        saveAsRecipe({
          data: {
            userId,
            id: dish.id,
            request: target === 'new' ? { target, ...(name !== '' && { name }) } : { target },
          },
        }),
      );
      if (!result.ok) setState({ error: writeErrorText(result.error) });
      return result.ok;
    });

  const field = 'flex flex-col gap-1 text-small font-semibold';
  return (
    <>
      {draft.offer && <DraftOffer draft={draft.offer} onResume={draft.resume} onDiscard={draft.discard} />}
      <section aria-labelledby="portion-title" className={`${card} flex flex-col gap-4`}>
        <h2 id="portion-title" className="text-lead font-bold">
          {m.diary_log_to({ day: date === today ? m.diary_today() : formatDay(date) })}
        </h2>
        {!open ? (
          <p className="text-muted">{m.dish_nothing_left()}</p>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void logIt(false);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <label className={field}>
                {m.diary_meal()}
                <select value={meal} className={selectControl} onChange={(e) => setMeal(e.target.value as DiaryMeal)}>
                  {meals.map((v) => (
                    <option key={v} value={v}>
                      {mealName[v]()}
                    </option>
                  ))}
                </select>
              </label>
              <label className={field}>
                {m.diary_quantity()}
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  required
                  value={quantity}
                  className={controlClass}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
              <label className={field}>
                {m.diary_unit()}
                <select
                  value={mode}
                  className={selectControl}
                  onChange={(e) => {
                    const next = e.target.value as Mode;
                    setMode(next);
                    setQuantity(next === 'grams' ? '300' : next === 'servings' ? '1' : '½');
                  }}
                >
                  <option value="fraction">{m.dish_unit_fraction()}</option>
                  {adjusted?.servings != null && <option value="servings">{m.dish_unit_servings()}</option>}
                  <option value="grams">{m.diary_unit_g()}</option>
                </select>
              </label>
            </div>
            {mode === 'fraction' && (
              <div role="group" aria-label={m.dish_quick_fractions()} className="flex flex-wrap gap-2">
                {QUICK_FRACTIONS.filter((f) => shareToLog(f, left) !== undefined).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={value !== undefined && Math.abs(value - f) < 0.001}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border bg-surface px-3 font-semibold tabular-nums hover:bg-surface-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-on-primary"
                    onClick={() => setQuantity(fractionLabel(f))}
                  >
                    {fractionLabel(f)}
                  </button>
                ))}
              </div>
            )}
            <p className="text-small text-muted" data-portion-preview aria-live="polite">
              {preview === undefined
                ? m.dish_portion_invalid()
                : [
                    m.dish_share({ fraction: fractionLabel(preview.fraction) }),
                    preview.grams === null ? null : `${formatAmount(preview.grams, 'g')} g`,
                    kcal(preview.nutrients.energyKcal),
                  ]
                    .filter((p) => p !== null)
                    .join(' · ')}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
                {m.diary_log_submit()}
              </button>
              <button
                type="button"
                className={secondaryButton}
                disabled={!hydrated || state === 'pending'}
                onClick={() => void logIt(true)}
              >
                {m.dish_add_rest_amount({ fraction: fractionLabel(left) })}
              </button>
            </div>
          </form>
        )}
        {typeof state === 'object' && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
      </section>
      <section aria-labelledby="dish-yield" className={`${card} grid gap-3 sm:grid-cols-2`}>
        <h2 id="dish-yield" className="text-lead font-bold sm:col-span-2">
          {m.dish_adjust()}
        </h2>
        <p className="text-small text-muted sm:col-span-2">{m.dish_adjust_text()}</p>
        <YieldFields value={yieldValue} onChange={setYield} />
        {adjusted !== undefined && (
          <div className="sm:col-span-2">
            <NutrientSummary ingredients={adjusted.ingredients} servings={adjusted.servings} />
          </div>
        )}
      </section>
      <IngredientEditor userId={userId} rows={rows} onChange={setRows} redirectTo={redirectTo} />
      <section aria-labelledby="dish-recipe" className={`${card} flex flex-col gap-3`}>
        <h2 id="dish-recipe" className="text-lead font-bold">
          {m.dish_keep()}
        </h2>
        <div className="flex flex-wrap items-end gap-2">
          {dirty && (
            <button
              type="button"
              className={secondaryButton}
              disabled={!hydrated || state === 'pending'}
              onClick={() => void run(() => saveAdjustments())}
            >
              {m.dish_save()}
            </button>
          )}
          {dish.recipeId != null && (
            <button
              type="button"
              className={secondaryButton}
              disabled={!hydrated || state === 'pending'}
              onClick={() => void toRecipe('linked')}
            >
              {m.dish_update_recipe()}
            </button>
          )}
          <label className={field}>
            {m.dish_new_recipe_name()}
            <input
              maxLength={200}
              value={newName}
              className={controlClass}
              onChange={(e) => setNewName(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={secondaryButton}
            disabled={!hydrated || state === 'pending'}
            onClick={() => void toRecipe('new')}
          >
            {m.dish_save_new_recipe()}
          </button>
          {open && (
            <button
              type="button"
              className={secondaryButton}
              disabled={!hydrated || state === 'pending'}
              onClick={() => void run(() => saveAdjustments({ finished: true }))}
            >
              {m.dish_finish()}
            </button>
          )}
        </div>
      </section>
    </>
  );
}
