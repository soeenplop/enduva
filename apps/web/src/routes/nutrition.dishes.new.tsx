import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { card, controlClass, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { draftOf, draftRows, toDraft } from '../nutrition/dish-draft';
import { addDish } from '../nutrition/dishes.functions';
import { useToday, writeErrorText } from '../nutrition/DiaryUi';
import {
  fromRows,
  IngredientEditor,
  NutrientSummary,
  parseYield,
  type IngredientRow,
  YieldFields,
} from '../nutrition/Dishes';
import { DraftOffer, useDishDraft } from '../nutrition/DraftOffer';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { type AddSearch, validateAddSearch } from './nutrition.add';

export const Route = createFileRoute('/nutrition/dishes/new')({
  validateSearch: (search: Record<string, unknown>): Omit<AddSearch, 'q'> => {
    const { q: _q, ...rest } = validateAddSearch(search);
    return rest;
  },
  head: () => ({ meta: [{ title: `${m.dish_new()} · ${m.meta_title()}` }] }),
  component: NewDishPage,
});

/** A dish cooked without a recipe (task 3.9): its ingredients and yield, then logging a portion of it. */
function NewDishPage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const today = useToday();
  const date = search.date ?? today;
  const write = useWrite(['diary', userId], '/nutrition/dishes/new');
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [yieldValue, setYield] = useState({ servings: '', totalGrams: '' });
  const [rows, setRows] = useState<IngredientRow[]>([]);
  const [state, setState] = useState<Status>('idle');
  const ingredients = fromRows(rows);
  const parsedYield = parseYield(yieldValue);
  const draft = useDishDraft(userId, toDraft('dish:new', name, yieldValue, rows), draftOf('dish:new'), (saved) => {
    setName(saved.name);
    setYield(saved.yield);
    setRows(draftRows(saved));
  });

  async function submit() {
    if (date === null) return;
    if (name.trim() === '' || ingredients === undefined || ingredients.length === 0 || parsedYield === undefined)
      return setState({ error: m.recipe_invalid() });
    setState('pending');
    const dish = {
      recipeId: null,
      name: name.trim().slice(0, 200),
      ingredients,
      ...parsedYield,
      cookedOn: date,
      finished: false,
    };
    const result = await write(addDish({ data: { userId, dish } }));
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    draft.clear();
    void navigate({ to: '/nutrition/dishes/$dishId', params: { dishId: result.data.id }, search: { ...search, date } });
  }

  return (
    <>
      <PageHeader
        id="dish-title"
        title={m.dish_new()}
        subtitle={m.dish_new_text()}
        actions={
          <Link to="/nutrition/recipes" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.recipes_back()}
          </Link>
        }
      />
      <form
        className="mx-auto flex w-full max-w-4xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {draft.offer && <DraftOffer draft={draft.offer} onResume={draft.resume} onDiscard={draft.discard} />}
        <section aria-labelledby="dish-basics" className={`${card} grid gap-3 sm:grid-cols-3`}>
          <h2 id="dish-basics" className="text-lead font-bold sm:col-span-3">
            {m.dish_basics()}
          </h2>
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.recipe_name()}
            <input
              required
              maxLength={200}
              value={name}
              className={controlClass}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <YieldFields value={yieldValue} onChange={setYield} />
          {ingredients !== undefined && ingredients.length > 0 && (
            <div className="sm:col-span-3">
              <NutrientSummary ingredients={ingredients} servings={parsedYield?.servings ?? null} />
            </div>
          )}
        </section>
        <IngredientEditor userId={userId} rows={rows} onChange={setRows} redirectTo="/nutrition/dishes/new" />
        {typeof state === 'object' && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
        <div>
          <button type="submit" className={primaryButton} disabled={!hydrated || date === null || state === 'pending'}>
            {m.dish_create()}
          </button>
        </div>
      </form>
    </>
  );
}
