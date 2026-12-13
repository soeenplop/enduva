import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { primaryButton, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { kcal, NutritionTabs, rowLink, useToday } from '../nutrition/DiaryUi';
import { Leftovers } from '../nutrition/Dishes';
import { loaded, recipesQuery } from '../nutrition/queries';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/nutrition/recipes/')({
  head: () => ({ meta: [{ title: `${m.recipes_title()} · ${m.meta_title()}` }] }),
  component: RecipesPage,
});

/** The user's recipes (task 3.9), by name, and the dishes with something left. */
function RecipesPage() {
  const { userId } = Route.useRouteContext();
  const today = useToday();
  const query = useQuery(recipesQuery(userId));
  useAccountGuard([query.data], '/nutrition/recipes');
  const items = loaded(query.data)?.items;
  return (
    <>
      <PageHeader
        id="recipes-title"
        title={m.recipes_title()}
        subtitle={m.recipes_subtitle()}
        actions={
          <>
            <Link to="/nutrition/dishes/new" className={`${secondaryButton} min-h-11 gap-2`}>
              {m.dish_new()}
            </Link>
            <Link to="/nutrition/recipes/new" className={`${primaryButton} min-h-11 gap-2`}>
              <Icon name="add" size={18} />
              {m.recipe_new()}
            </Link>
          </>
        }
      />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {query.isError ? (
          <LoadError message={m.recipes_error()} onRetry={() => void query.refetch()} />
        ) : items === undefined ? (
          <p className="text-muted">{m.foods_loading()}</p>
        ) : items.length === 0 ? (
          <p className={`${box} p-4 text-muted`}>{m.recipes_empty()}</p>
        ) : (
          <ul aria-label={m.recipes_title()} className={`${box} divide-y divide-border`}>
            {items.map((recipe) => (
              <li key={recipe.id}>
                <Link to="/nutrition/recipes/$recipeId" params={{ recipeId: recipe.id }} className={rowLink}>
                  <span className="truncate font-semibold">{recipe.name}</span>
                  <span className="shrink-0 text-small text-muted">
                    {recipe.servings != null
                      ? m.recipe_kcal_per_serving({ kcal: kcal((recipe.nutrients.energyKcal ?? 0) / recipe.servings) })
                      : kcal(recipe.nutrients.energyKcal)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {today !== null && (
          <Leftovers userId={userId} target={{ date: today, meal: 'lunch' }} redirectTo="/nutrition/recipes" />
        )}
      </div>
    </>
  );
}
