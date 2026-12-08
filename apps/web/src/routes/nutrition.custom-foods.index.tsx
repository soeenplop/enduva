import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { primaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { NutritionTabs, rowLink } from '../nutrition/DiaryUi';
import { customFoodsQuery, loaded } from '../nutrition/queries';
import { kcalPer100 } from '../nutrition/ui';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/nutrition/custom-foods/')({
  head: () => ({ meta: [{ title: `${m.custom_foods_title()} · ${m.meta_title()}` }] }),
  component: CustomFoodsPage,
});

/** The user's own foods (task 3.6), by name. */
function CustomFoodsPage() {
  const { userId } = Route.useRouteContext();
  const query = useQuery(customFoodsQuery(userId));
  useAccountGuard([query.data], '/nutrition/custom-foods');
  const items = loaded(query.data)?.items;
  return (
    <>
      <PageHeader
        id="custom-foods-title"
        title={m.custom_foods_title()}
        subtitle={m.custom_foods_subtitle()}
        actions={
          <Link to="/nutrition/custom-foods/new" className={`${primaryButton} min-h-11 gap-2`}>
            <Icon name="add" size={18} />
            {m.custom_food_new()}
          </Link>
        }
      />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {query.isError ? (
          <LoadError message={m.custom_foods_error()} onRetry={() => void query.refetch()} />
        ) : items === undefined ? (
          <p className="text-muted">{m.foods_loading()}</p>
        ) : items.length === 0 ? (
          <p className={`${box} p-4 text-muted`}>{m.custom_foods_empty()}</p>
        ) : (
          <ul aria-label={m.custom_foods_title()} className={`${box} divide-y divide-border`}>
            {items.map((food) => (
              <li key={food.id}>
                <Link to="/nutrition/custom-foods/$foodId" params={{ foodId: food.id }} className={rowLink}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold">{food.name}</span>
                    {food.brand != null && <span className="truncate text-small text-muted">{food.brand}</span>}
                  </span>
                  {food.nutrients.energyKcal != null && (
                    <span className="shrink-0 text-small text-muted">
                      {kcalPer100(food.nutrients.energyKcal, food.basis)}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
