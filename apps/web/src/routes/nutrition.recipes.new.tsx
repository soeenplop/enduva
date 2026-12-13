import { createFileRoute, Link } from '@tanstack/react-router';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { RecipeForm } from '../nutrition/RecipeForm';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/nutrition/recipes/new')({
  head: () => ({ meta: [{ title: `${m.recipe_new()} · ${m.meta_title()}` }] }),
  component: NewRecipePage,
});

function NewRecipePage() {
  const { userId } = Route.useRouteContext();
  return (
    <>
      <PageHeader
        id="recipe-title"
        title={m.recipe_new()}
        actions={
          <Link to="/nutrition/recipes" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.recipes_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <RecipeForm userId={userId} />
      </div>
    </>
  );
}
