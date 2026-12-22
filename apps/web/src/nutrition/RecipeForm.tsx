import type { Recipe } from '@enduva/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { card, controlClass, primaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { addRecipe, editRecipe } from './dishes.functions';
import { writeErrorText } from './DiaryUi';
import { fromRows, IngredientEditor, NutrientSummary, parseYield, toRows, YieldFields, yieldDraft } from './Dishes';
import { draftOf, draftRows, toDraft } from './dish-draft';
import { DraftOffer, useDishDraft } from './DraftOffer';
import { type Status, useWrite } from './write';

/** Creates a recipe, or edits `recipe`: name, yield and ingredients, with the computed totals. */
export function RecipeForm({ userId, recipe }: Readonly<{ userId: string; recipe?: Recipe }>) {
  const redirectTo = recipe === undefined ? '/nutrition/recipes/new' : `/nutrition/recipes/${recipe.id}`;
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [name, setName] = useState(recipe?.name ?? '');
  const [yieldValue, setYield] = useState(() => yieldDraft(recipe?.servings, recipe?.totalGrams));
  const [rows, setRows] = useState(() => toRows(recipe?.ingredients ?? []));
  const [state, setState] = useState<Status>('idle');
  const ingredients = fromRows(rows);
  const parsedYield = parseYield(yieldValue);
  const target = recipe === undefined ? 'recipe:new' : (`recipe:${recipe.id}` as const);
  const draft = useDishDraft(userId, toDraft(target, name, yieldValue, rows), draftOf(target, recipe), (saved) => {
    setName(saved.name);
    setYield(saved.yield);
    setRows(draftRows(saved));
  });

  async function submit() {
    if (name.trim() === '' || ingredients === undefined || ingredients.length === 0 || parsedYield === undefined)
      return setState({ error: m.recipe_invalid() });
    setState('pending');
    const data = { name: name.trim().slice(0, 200), ingredients, ...parsedYield };
    const result = await write(
      recipe === undefined
        ? addRecipe({ data: { userId, recipe: data } })
        : editRecipe({ data: { userId, id: recipe.id, version: recipe.version, recipe: data } }),
    );
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    draft.clear();
    setState('idle');
    if (recipe === undefined)
      void navigate({ to: '/nutrition/recipes/$recipeId', params: { recipeId: result.data.id }, replace: true });
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {draft.offer && <DraftOffer draft={draft.offer} onResume={draft.resume} onDiscard={draft.discard} />}
      <section aria-labelledby="recipe-basics" className={`${card} grid gap-3 sm:grid-cols-3`}>
        <h2 id="recipe-basics" className="text-lead font-bold sm:col-span-3">
          {m.recipe_basics()}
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
      <IngredientEditor userId={userId} rows={rows} onChange={setRows} redirectTo={redirectTo} />
      {typeof state === 'object' && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      <div>
        <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
          {m.recipe_save()}
        </button>
      </div>
    </form>
  );
}
