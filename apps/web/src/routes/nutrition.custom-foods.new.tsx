import { createFileRoute, Link } from '@tanstack/react-router';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { CustomFoodForm } from '../nutrition/CustomFoodForm';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/nutrition/custom-foods/new')({
  head: () => ({ meta: [{ title: `${m.custom_food_new()} · ${m.meta_title()}` }] }),
  component: NewCustomFoodPage,
});

function NewCustomFoodPage() {
  const { userId } = Route.useRouteContext();
  return (
    <>
      <PageHeader
        id="custom-food-title"
        title={m.custom_food_new()}
        actions={
          <Link to="/nutrition/custom-foods" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.custom_foods_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <CustomFoodForm userId={userId} />
      </div>
    </>
  );
}
