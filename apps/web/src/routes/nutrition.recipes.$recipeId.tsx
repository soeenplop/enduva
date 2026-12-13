import type { Recipe } from '@enduva/api-client';
import { DiaryMeal as DiaryMealSchema } from '@enduva/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { isDay, parseQuantity } from '../nutrition/diary';
import { cook, removeRecipe } from '../nutrition/dishes.functions';
import { useToday, writeErrorText } from '../nutrition/DiaryUi';
import { loaded, recipeQuery } from '../nutrition/queries';
import { RecipeForm } from '../nutrition/RecipeForm';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { dangerButton } from '../strength/ui';

interface RecipeSearch {
  /** Set when coming from adding to a meal: the dish is logged there after cooking. */
  readonly date?: string;
  readonly meal?: 'breakfast' | 'lunch' | 'dinner' | 'snack';
}

export const Route = createFileRoute('/nutrition/recipes/$recipeId')({
  validateSearch: (search: Record<string, unknown>): RecipeSearch => {
    const meal = DiaryMealSchema.safeParse(search['meal']);
    return { ...(isDay(search['date']) && { date: search['date'] }), ...(meal.success && { meal: meal.data }) };
  },
  head: () => ({ meta: [{ title: `${m.recipe_edit()} · ${m.meta_title()}` }] }),
  component: RecipePage,
});

function RecipePage() {
  const { userId } = Route.useRouteContext();
  const { recipeId } = Route.useParams();
  const search = Route.useSearch();
  const query = useQuery(recipeQuery(userId, recipeId));
  useAccountGuard([query.data], `/nutrition/recipes/${recipeId}`);
  const recipe = loaded(query.data);
  let body;
  if (query.isError) body = <LoadError message={m.recipes_error()} onRetry={() => void query.refetch()} />;
  else if (query.data === 'not_found') body = <p className={`${box} p-4 text-muted`}>{m.recipe_not_found()}</p>;
  else if (recipe === undefined) body = <p className="text-muted">{m.foods_loading()}</p>;
  else
    body = (
      <>
        <CookRecipe userId={userId} recipe={recipe} date={search.date} meal={search.meal} />
        {/* No key on the version: a conflict's refetch keeps the draft and its notice. */}
        <RecipeForm userId={userId} recipe={recipe} />
        <DeleteRecipe userId={userId} recipe={recipe} />
      </>
    );
  return (
    <>
      <PageHeader
        id="recipe-title"
        title={recipe?.name ?? m.recipe_edit()}
        actions={
          <Link to="/nutrition/recipes" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.recipes_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">{body}</div>
    </>
  );
}

/** Cooks the recipe: a dish with a snapshot of the ingredients, then logging a portion of it. */
function CookRecipe({
  userId,
  recipe,
  date,
  meal,
}: Readonly<{ userId: string; recipe: Recipe; date: string | undefined; meal: RecipeSearch['meal'] }>) {
  const write = useWrite(['diary', userId], `/nutrition/recipes/${recipe.id}`);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const today = useToday();
  const [weight, setWeight] = useState('');
  const [state, setState] = useState<Status>('idle');
  async function submit() {
    const cookedOn = date ?? today;
    if (cookedOn === null) return;
    const totalGrams = weight.trim() === '' ? undefined : parseQuantity(weight);
    if (totalGrams === undefined && weight.trim() !== '') return setState({ error: m.recipe_invalid() });
    setState('pending');
    const result = await write(
      cook({ data: { userId, id: recipe.id, cook: { cookedOn, ...(totalGrams !== undefined && { totalGrams }) } } }),
    );
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    void navigate({
      to: '/nutrition/dishes/$dishId',
      params: { dishId: result.data.id },
      search: { date: cookedOn, ...(meal !== undefined && { meal }) },
    });
  }
  return (
    <section aria-labelledby="cook-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="cook-title" className="text-lead font-bold">
        {m.recipe_cook()}
      </h2>
      <p className="text-small text-muted">{m.recipe_cook_text()}</p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.recipe_cooked_weight()}
          <input
            inputMode="decimal"
            autoComplete="off"
            value={weight}
            placeholder={recipe.totalGrams == null ? '' : String(recipe.totalGrams)}
            className={`${controlClass} w-40`}
            onChange={(e) => setWeight(e.target.value)}
          />
        </label>
        <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
          {m.recipe_cook_submit()}
        </button>
      </form>
      {typeof state === 'object' && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
    </section>
  );
}

/** Deleting asks first; dishes already cooked keep their snapshot. */
function DeleteRecipe({ userId, recipe }: Readonly<{ userId: string; recipe: Recipe }>) {
  const write = useWrite(['diary', userId], `/nutrition/recipes/${recipe.id}`);
  const navigate = useNavigate();
  const [step, setStep] = useState<Status | 'confirm'>('idle');
  async function confirm() {
    setStep('pending');
    const result = await write(removeRecipe({ data: { userId, id: recipe.id, version: recipe.version } }));
    if (result.ok || result.error === 'not_found') return void navigate({ to: '/nutrition/recipes' });
    setStep({ error: writeErrorText(result.error) });
  }
  return (
    <section aria-label={m.recipe_delete()} className={`${box} flex flex-wrap items-center gap-3 border-danger p-4`}>
      <h2 className="flex-1 text-lead text-danger">{m.recipe_delete()}</h2>
      {step === 'idle' ? (
        <button type="button" className={dangerButton} onClick={() => setStep('confirm')}>
          {m.strength_delete()}
        </button>
      ) : (
        <>
          <p className="w-full text-small text-muted">{m.recipe_delete_text()}</p>
          {typeof step === 'object' && (
            <p role="alert" className="w-full text-danger">
              {step.error}
            </p>
          )}
          <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
            {m.strength_delete_confirm()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => setStep('idle')}>
            {m.strength_cancel()}
          </button>
        </>
      )}
    </section>
  );
}
