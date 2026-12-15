import type { Recipe } from '@enduva/api-client';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { card, controlClass, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { addRecipe, editRecipe } from './dishes.functions';
import { writeErrorText } from './DiaryUi';
import { fromRows, IngredientEditor, NutrientSummary, parseYield, toRows, YieldFields, yieldDraft } from './Dishes';
import { draftRows, loadRecipeDraft, type RecipeDraft, storeRecipeDraft, toDraft } from './recipe-draft';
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
  const recipeId = recipe?.id ?? null;
  // The form as it opened: a draft is only kept, and offered, when it differs from that.
  const [initial] = useState(() => JSON.stringify(toDraft(recipeId, name, yieldValue, rows)));
  // An earlier draft to offer: undefined until the browser was checked, null once there is none or it was decided.
  const [offer, setOffer] = useState<RecipeDraft | null>();
  if (hydrated && offer === undefined) {
    const saved = loadRecipeDraft(userId, recipeId);
    setOffer(saved && JSON.stringify(saved) !== initial ? saved : null);
  }

  useEffect(() => {
    // Until the user continues or discards an earlier draft, it stays as it was.
    if (offer !== null) return;
    const draft = toDraft(recipeId, name, yieldValue, rows);
    if (JSON.stringify(draft) !== initial) storeRecipeDraft(userId, draft);
    else if (loadRecipeDraft(userId, recipeId)) storeRecipeDraft(userId, undefined);
  }, [offer, userId, recipeId, name, yieldValue, rows, initial]);

  function resume(draft: RecipeDraft) {
    setName(draft.name);
    setYield(draft.yield);
    setRows(draftRows(draft));
    setOffer(null);
  }

  function discard() {
    storeRecipeDraft(userId, undefined);
    setOffer(null);
  }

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
    storeRecipeDraft(userId, undefined);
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
      {offer && (
        <div role="status" className={`${card} flex flex-wrap items-center gap-3`}>
          <p className="min-w-0 flex-1">{m.recipe_draft_found()}</p>
          <button type="button" className={primaryButton} onClick={() => resume(offer)}>
            {m.recipe_draft_continue()}
          </button>
          <button type="button" className={secondaryButton} onClick={discard}>
            {m.recipe_draft_discard()}
          </button>
        </div>
      )}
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
