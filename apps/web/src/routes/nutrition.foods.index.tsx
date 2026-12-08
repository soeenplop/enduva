import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { PageHeader } from '../components/PageHeader';
import { FoodResults, FoodSearchForm, NutritionTabs, rowLink } from '../nutrition/DiaryUi';
import { isGtin } from '../nutrition/gtin';
import { m } from '../paraglide/messages.js';

interface FoodSearch {
  readonly q?: string;
}

const validateSearch = (search: Record<string, unknown>): FoodSearch => {
  const q = typeof search['q'] === 'string' ? search['q'].trim().slice(0, 100) : '';
  return q === '' ? {} : { q };
};

export const Route = createFileRoute('/nutrition/foods/')({
  validateSearch,
  head: () => ({ meta: [{ title: `${m.foods_title()} · ${m.meta_title()}` }] }),
  component: FoodSearchPage,
});

/**
 * The food search (tasks 3.1, 3.2): the catalog's datasets in de/en, with their attribution; a valid GTIN barcode
 * looks the product up; anything else, numeric names included, is a text search.
 */
function FoodSearchPage() {
  const { userId } = Route.useRouteContext();
  const { q } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader id="nutrition-title" title={m.foods_title()} subtitle={m.foods_subtitle()} />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <FoodSearchForm
          q={q}
          onSearch={(value) => {
            if (isGtin(value)) {
              void navigate({ to: '/nutrition/foods/$source/$ref', params: { source: 'off', ref: value } });
              return;
            }
            void navigate({ to: '/nutrition/foods', search: validateSearch({ q: value }), replace: true });
          }}
        />
        {q === undefined ? (
          <p className="text-muted">{m.foods_hint()}</p>
        ) : (
          <FoodResults
            userId={userId}
            q={q}
            redirectTo={`/nutrition/foods?q=${encodeURIComponent(q)}`}
            row={(food, content) => (
              <Link
                to="/nutrition/foods/$source/$ref"
                params={{ source: food.source, ref: food.ref }}
                className={rowLink}
              >
                {content}
              </Link>
            )}
          />
        )}
      </div>
    </>
  );
}
