import { FoodPicture } from '../nutrition/FoodPicture';
import { FoodSource } from '@enduva/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, primaryButton, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { BarcodeTextSearch } from '../nutrition/BarcodeTextSearch';
import { foodQuery } from '../nutrition/queries';
import { Attributions, formatAmount, nutrientRows, servingName } from '../nutrition/ui';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

export const Route = createFileRoute('/nutrition/foods/$source/$ref')({
  head: () => ({ meta: [{ title: `${m.food_detail_title()} · ${m.meta_title()}` }] }),
  component: FoodPage,
});

/** Rendered per request, so the label resolves in the active locale (not the one at module load). */
function BackLink() {
  return (
    <Link to="/nutrition/foods" className={`${secondaryButton} min-h-11 gap-2`}>
      <Icon name="arrowBack" size={18} />
      {m.foods_back()}
    </Link>
  );
}

/** One food: nutrients per 100 g or ml, typical servings and the dataset's attribution. An OFF ref is a barcode. */
function FoodPage() {
  const { userId } = Route.useRouteContext();
  const params = Route.useParams();
  const source = FoodSource.safeParse(params.source);
  const query = useQuery({
    ...foodQuery(userId, getLocale(), source.data ?? 'bls', params.ref),
    enabled: source.success,
  });
  useAccountGuard([query.data], `/nutrition/foods/${params.source}/${params.ref}`);
  if (!source.success || query.data === 'not_found') {
    return (
      <>
        <PageHeader id="food-title" title={m.food_detail_title()} actions={<BackLink />} />
        <div className={`${box} mx-auto flex w-full max-w-4xl flex-col items-start gap-3 p-4`}>
          <p className="text-muted">{source.data === 'off' ? m.food_barcode_not_found() : m.food_not_found()}</p>
          {source.data === 'off' && <BarcodeTextSearch barcode={params.ref} />}
        </div>
      </>
    );
  }
  if (query.isError) return <LoadError message={m.food_error()} onRetry={() => void query.refetch()} />;
  if (query.isPending || typeof query.data !== 'object' || query.data === null) {
    return <p className="text-muted">{m.foods_loading()}</p>;
  }
  const food = query.data;
  const subtitle = [food.brand ?? (food.source === 'bls' ? 'BLS' : null), food.quantity, food.note]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <PageHeader
        id="food-title"
        title={food.name}
        subtitle={subtitle || undefined}
        actions={
          <>
            <BackLink />
            <Link
              to="/nutrition/log/$source/$ref"
              params={{ source: food.source, ref: food.ref }}
              className={`${primaryButton} min-h-11 gap-2`}
            >
              <Icon name="add" size={18} />
              {m.diary_add_food()}
            </Link>
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <div className="flex items-center gap-4">
          <FoodPicture name={food.name} imageUrl={food.imageUrl} large />
          <div>
            {food.designation && <p className="font-semibold">{food.designation}</p>}
            {food.imageUrl && <span className="text-small text-muted">© Open Food Facts · CC BY-SA 3.0</span>}
          </div>
        </div>
        {food.source === 'off' && (
          <p className="text-small">
            <BarcodeTextSearch barcode={food.ref} />
          </p>
        )}
        <section aria-labelledby="food-nutrients" className={card}>
          <h2 id="food-nutrients" className="mb-3 text-title font-bold">
            {food.basis === 'ml' ? m.food_nutrients_ml() : m.food_nutrients()}
          </h2>
          <table className="w-full text-left">
            <tbody className="divide-y divide-border">
              {nutrientRows.map(({ key, label, unit, sub }) => {
                const value = food.nutrients[key];
                return (
                  <tr key={key}>
                    <th scope="row" className={`py-2 font-normal ${sub ? 'pl-4 text-muted' : ''}`}>
                      {label()}
                    </th>
                    <td className="py-2 text-right tabular-nums">
                      {value === null ? m.food_no_value() : `${formatAmount(value, unit)} ${unit}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
        {food.servings.length > 0 && (
          <section aria-labelledby="food-servings" className={card}>
            <h2 id="food-servings" className="mb-3 text-title font-bold">
              {m.food_servings()}
            </h2>
            <ul className="flex flex-col gap-1">
              {food.servings.map((serving) => (
                <li key={serving.unit}>
                  {servingName[serving.unit]()} = {formatAmount(serving.grams, 'g')} g
                </li>
              ))}
            </ul>
          </section>
        )}
        <Attributions attributions={[food.attribution]} />
      </div>
    </>
  );
}
