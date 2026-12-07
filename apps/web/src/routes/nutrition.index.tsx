import type { FoodLocale, FoodSummary } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { controlClass, secondaryButton } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { foodSearchQuery } from '../nutrition/queries';
import { Attributions, kcalPer100 } from '../nutrition/ui';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

interface FoodSearch {
  readonly q?: string;
}

const validateSearch = (search: Record<string, unknown>): FoodSearch => {
  const q = typeof search['q'] === 'string' ? search['q'].trim().slice(0, 100) : '';
  return q === '' ? {} : { q };
};

export const Route = createFileRoute('/nutrition/')({
  validateSearch,
  head: () => ({ meta: [{ title: `${m.nutrition_title()} · ${m.meta_title()}` }] }),
  component: FoodSearchPage,
});

/** An Open Food Facts barcode typed into the search (EAN-8, UPC-A, EAN-13, GTIN-14) opens the product instead. */
const isBarcode = (q: string) => /^[0-9]{8,14}$/.test(q);

/**
 * The food search (tasks 3.1, 3.2): the catalog's datasets in de/en, with their attribution; a barcode looks the
 * product up. The diary comes in 3.6.
 */
function FoodSearchPage() {
  const { userId } = Route.useRouteContext();
  const { q } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader id="nutrition-title" title={m.nutrition_title()} subtitle={m.foods_subtitle()} />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <form
          key={q ?? ''}
          role="search"
          aria-label={m.foods_search_label()}
          className={`${box} flex flex-wrap items-end gap-3 p-4`}
          onSubmit={(event) => {
            event.preventDefault();
            const search = validateSearch(Object.fromEntries(new FormData(event.currentTarget)));
            if (search.q !== undefined && isBarcode(search.q)) {
              void navigate({ to: '/nutrition/foods/$source/$ref', params: { source: 'off', ref: search.q } });
              return;
            }
            void navigate({ to: '/nutrition', search, replace: true });
          }}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
            {m.foods_search()}
            <input type="search" name="q" defaultValue={q ?? ''} className={controlClass} />
          </label>
          <button type="submit" className={`${secondaryButton} h-11`}>
            {m.foods_search_submit()}
          </button>
        </form>
        {q === undefined ? (
          <p className="text-muted">{m.foods_hint()}</p>
        ) : (
          <Results userId={userId} locale={getLocale()} q={q} />
        )}
      </div>
    </>
  );
}

function Results({ userId, locale, q }: Readonly<{ userId: string; locale: FoodLocale; q: string }>) {
  const query = useQuery(foodSearchQuery(userId, locale, q));
  useAccountGuard([query.data], `/nutrition?q=${encodeURIComponent(q)}`);
  if (query.isError) return <LoadError message={m.foods_error()} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.foods_loading()}</p>;
  const result = typeof query.data === 'object' && query.data !== null ? query.data : undefined;
  const items = result?.items ?? [];
  return (
    <section aria-label={m.foods_list_label()} className="flex flex-col gap-3">
      {items.length === 0 ? (
        <p className={`${box} p-4 text-muted`}>{m.foods_empty()}</p>
      ) : (
        <ul className={`${box} divide-y divide-border`}>
          {items.map((food) => (
            <FoodRow key={`${food.source}:${food.ref}`} food={food} />
          ))}
        </ul>
      )}
      <Attributions attributions={result?.attributions ?? []} />
    </section>
  );
}

function FoodRow({ food }: Readonly<{ food: FoodSummary }>) {
  return (
    <li>
      <Link
        to="/nutrition/foods/$source/$ref"
        params={{ source: food.source, ref: food.ref }}
        className="flex min-h-14 items-center justify-between gap-4 px-4 py-2 hover:bg-surface-muted"
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{food.name}</span>
          {food.brand !== null && <span className="truncate text-small text-muted">{food.brand}</span>}
        </span>
        {food.energyKcal !== null && (
          <span className="shrink-0 text-small text-muted">{kcalPer100(food.energyKcal, food.basis)}</span>
        )}
      </Link>
    </li>
  );
}
