import type { DiaryRecent, DishIngredient } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { box, useAccountGuard } from '../activities/ui';
import { controlClass, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { snapshot } from './diary';
import { rowLink } from './DiaryUi';
import { isGtin } from './gtin';
import { formatAmount } from './ui';
import { customFoodsQuery, diaryRecentsQuery, favouritesQuery, foodQuery, foodSearchQuery, loaded } from './queries';

// Adding an ingredient to a recipe or dish offers what adding to the diary does (#649): the catalog and the user's own
// foods by name, a barcode typed into the search, the recent and favourite foods; AI recognition sits next to it
// (IngredientRecognition).

const DEFAULT_AMOUNT = 100;

/** A recent food as an ingredient: as last logged, with the same amount and snapshot, like "log again" in the diary. */
export const fromRecent = (recent: DiaryRecent): DishIngredient => ({
  foodSource: recent.foodSource,
  foodRef: recent.foodRef,
  name: recent.name.slice(0, 200),
  amount: recent.amount,
  amountUnit: recent.amountUnit,
  nutrients: recent.nutrients,
});
const QUICK_LIMIT = 10;

/** Search the catalog and the user's own foods, or look up a barcode; a hit is added with 100 g or ml. */
export function IngredientPicker({
  userId,
  onAdd,
  redirectTo,
}: Readonly<{ userId: string; onAdd: (ingredient: DishIngredient) => void; redirectTo: string }>) {
  const hydrated = useHydrated();
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string>();
  const [quickOpen, setQuickOpen] = useState(false);
  const queryClient = useQueryClient();
  const search = useQuery({ ...foodSearchQuery(userId, getLocale(), q), enabled: q !== '' });
  const custom = useQuery({ ...customFoodsQuery(userId), enabled: q !== '' || quickOpen });
  const recents = useQuery({ ...diaryRecentsQuery(userId), enabled: quickOpen });
  const favourites = useQuery({ ...favouritesQuery(userId), enabled: quickOpen });
  useAccountGuard([search.data, custom.data, recents.data, favourites.data], redirectTo);
  const needle = q.toLocaleLowerCase();
  const own = (loaded(custom.data)?.items ?? []).filter((f) => f.name.toLocaleLowerCase().includes(needle)).slice(0, 5);
  const hits = loaded(search.data)?.items ?? [];

  function added(ingredient: DishIngredient) {
    onAdd(ingredient);
    setQ('');
    setDraft('');
  }

  /** A food of the user's own, by id, at the default amount. */
  async function addCustom(id: string) {
    setError(undefined);
    const foods = loaded(await queryClient.fetchQuery(customFoodsQuery(userId)).catch(() => null));
    const food = foods?.items.find((f) => f.id === id);
    if (food === undefined) return setError(m.food_error());
    added({
      foodSource: 'custom',
      foodRef: food.id,
      name: food.name,
      amount: DEFAULT_AMOUNT,
      amountUnit: food.basis,
      nutrients: snapshot(food.nutrients, DEFAULT_AMOUNT),
    });
  }

  async function addCatalog(source: 'bls' | 'off', ref: string) {
    setError(undefined);
    const answer = await queryClient.fetchQuery(foodQuery(userId, getLocale(), source, ref)).catch(() => null);
    const food = loaded(answer);
    if (food === undefined)
      return setError(
        answer === 'not_found' && source === 'off'
          ? m.recipe_ingredient_barcode_not_found({ barcode: ref })
          : m.food_error(),
      );
    added({
      foodSource: food.source,
      foodRef: food.ref,
      name: food.name.slice(0, 200),
      amount: DEFAULT_AMOUNT,
      amountUnit: food.basis,
      nutrients: snapshot(food.nutrients, DEFAULT_AMOUNT),
    });
  }

  /** A barcode is looked up directly, as in the diary's search; anything else searches by name. */
  function submit() {
    const value = draft.trim().slice(0, 100);
    if (isGtin(value)) return void addCatalog('off', value);
    setError(undefined);
    setQ(value);
  }

  const recentItems = (loaded(recents.data)?.items ?? []).slice(0, QUICK_LIMIT);
  const favouriteItems = (loaded(favourites.data)?.items ?? []).slice(0, QUICK_LIMIT);

  return (
    <div className="flex flex-col gap-2">
      {/* Not a <form>: the picker sits inside the recipe or dish form, and forms can't nest. */}
      <div role="search" aria-label={m.recipe_ingredient_search()} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
          {m.recipe_ingredient_add()}
          <input
            type="search"
            value={draft}
            className={controlClass}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              submit();
            }}
          />
        </label>
        <button type="button" className={`${secondaryButton} h-11`} disabled={!hydrated} onClick={submit}>
          {m.foods_search_submit()}
        </button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      {q !== '' && (
        <ul aria-label={m.recipe_ingredient_results()} className={`${box} divide-y divide-border`}>
          {own.map((food) => (
            <li key={`custom:${food.id}`}>
              <button type="button" className={`${rowLink} w-full text-left`} onClick={() => void addCustom(food.id)}>
                <span className="truncate font-semibold">{food.name}</span>
                <span className="text-small text-muted">{m.custom_foods_title()}</span>
              </button>
            </li>
          ))}
          {hits.map((food) => (
            <li key={`${food.source}:${food.ref}`}>
              <button
                type="button"
                className={`${rowLink} w-full text-left`}
                onClick={() => void addCatalog(food.source, food.ref)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold">{food.name}</span>
                  {food.brand !== null && <span className="truncate text-small text-muted">{food.brand}</span>}
                </span>
              </button>
            </li>
          ))}
          {search.isFetching && <li className="p-3 text-small text-muted">{m.foods_loading()}</li>}
          {!search.isFetching && hits.length === 0 && own.length === 0 && (
            <li className="p-3 text-small text-muted">{m.foods_empty()}</li>
          )}
        </ul>
      )}
      <details onToggle={(e) => setQuickOpen(e.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-2 text-small font-semibold text-primary">
          {m.recipe_ingredient_quick()}
        </summary>
        {quickOpen && (
          <div className="flex flex-col gap-2">
            {favouriteItems.length > 0 && (
              <ul aria-label={m.diary_favourites()} className={`${box} divide-y divide-border`}>
                {favouriteItems.map((favourite) => (
                  <li key={favourite.id}>
                    <button
                      type="button"
                      className={`${rowLink} w-full text-left`}
                      onClick={() =>
                        void (favourite.foodSource === 'custom'
                          ? addCustom(favourite.foodRef)
                          : addCatalog(favourite.foodSource, favourite.foodRef))
                      }
                    >
                      <span className="flex items-center gap-2 truncate font-semibold">
                        <Icon name="star" filled size={18} />
                        {favourite.name}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {recentItems.length > 0 && (
              <ul aria-label={m.diary_recents()} className={`${box} divide-y divide-border`}>
                {recentItems.map((recent) => (
                  <li key={`${recent.foodSource}:${recent.foodRef}`}>
                    <button
                      type="button"
                      className={`${rowLink} w-full text-left`}
                      onClick={() => added(fromRecent(recent))}
                    >
                      <span className="truncate font-semibold">{recent.name}</span>
                      <span className="shrink-0 text-small text-muted">{`${formatAmount(recent.amount, recent.amountUnit)} ${recent.amountUnit}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {(recents.isFetching || favourites.isFetching) && (
              <p className="text-small text-muted">{m.foods_loading()}</p>
            )}
            {!recents.isFetching &&
              !favourites.isFetching &&
              recentItems.length === 0 &&
              favouriteItems.length === 0 && <p className="text-small text-muted">{m.foods_empty()}</p>}
          </div>
        )}
      </details>
    </div>
  );
}
