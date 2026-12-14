import type { DiaryEntry } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { entryFoodRef, entryFoodView, fromCatalog, fromCustom } from './diary';
import { FoodPicture } from './FoodPicture';
import { customFoodsQuery, foodQuery, loaded } from './queries';
import { kcalPer100 } from './ui';

/**
 * A diary row's thumbnail: the Open Food Facts photo (read with the food, cached), else the illustration for its name.
 * Only OFF foods have photos, so other entries need no request.
 */
export function EntryPicture({ userId, entry }: Readonly<{ userId: string; entry: DiaryEntry }>) {
  const food = entryFoodRef(entry);
  const isOff = food?.source === 'off';
  const query = useQuery({ ...foodQuery(userId, getLocale(), 'off', food?.ref ?? ''), enabled: isOff });
  return <FoodPicture name={entry.name ?? ''} imageUrl={isOff ? loaded(query.data)?.imageUrl : undefined} />;
}

/**
 * The food of an entry as the log screen shows it: photo, designation, brand, package size and energy, with a link to
 * the food's page. Falls back to the stored name and the illustration while the food is loading or gone.
 */
export function EntryFoodHeader({ userId, entry }: Readonly<{ userId: string; entry: DiaryEntry }>) {
  const ref = entryFoodRef(entry);
  const catalogSource = ref?.source === 'bls' || ref?.source === 'off' ? ref.source : undefined;
  const catalog = useQuery({
    ...foodQuery(userId, getLocale(), catalogSource ?? 'bls', ref?.ref ?? ''),
    enabled: catalogSource !== undefined,
  });
  const custom = useQuery({ ...customFoodsQuery(userId), enabled: ref?.source === 'custom' });
  if (ref === undefined) return null;
  const catalogFood = loaded(catalog.data);
  const customFood = loaded(custom.data)?.items.find((f) => f.id === ref.ref);
  const food =
    catalogSource === undefined ? customFood && fromCustom(customFood) : catalogFood && fromCatalog(catalogFood);
  const view = entryFoodView(entry, food);
  const energy = food?.nutrients.energyKcal;
  const details = [...view.details, ...(energy == null || food === undefined ? [] : [kcalPer100(energy, food.basis)])];
  const linkClass = `${secondaryButton} min-h-11 gap-2 self-start`;
  return (
    <section aria-label={m.diary_entry_food()} className="flex items-center gap-4">
      <FoodPicture name={view.name} imageUrl={view.imageUrl} large />
      <div className="flex min-w-0 flex-col gap-1">
        {view.designation && <p className="font-semibold">{view.designation}</p>}
        {details.length > 0 && <p className="text-small text-muted">{details.join(' · ')}</p>}
        {view.imageUrl && <span className="text-small text-muted">© Open Food Facts · CC BY-SA 3.0</span>}
        {food !== undefined &&
          (catalogSource === undefined ? (
            <Link to="/nutrition/custom-foods/$foodId" params={{ foodId: ref.ref }} className={linkClass}>
              {m.diary_food_details()}
            </Link>
          ) : (
            <Link
              to="/nutrition/foods/$source/$ref"
              params={{ source: catalogSource, ref: ref.ref }}
              className={linkClass}
            >
              {m.diary_food_details()}
            </Link>
          ))}
      </div>
    </section>
  );
}
