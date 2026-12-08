import type { DiaryMeal } from '@enduva/api-client';
import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';

const linkClass = 'font-semibold text-primary underline';

/**
 * Searches the catalog for an Open Food Facts barcode as text, both after a miss and next to a found product: the
 * catalog may hold the same product, or one with the barcode in its name. From the log page it stays on the add flow
 * of that day and meal.
 */
export function BarcodeTextSearch({
  barcode,
  log,
}: Readonly<{ barcode: string; log?: { readonly date: string; readonly meal: DiaryMeal } }>) {
  return log === undefined ? (
    <Link to="/nutrition/foods" search={{ q: barcode }} className={linkClass}>
      {m.food_barcode_search_text()}
    </Link>
  ) : (
    <Link to="/nutrition/add" search={{ date: log.date, meal: log.meal, q: barcode }} className={linkClass}>
      {m.food_barcode_search_text()}
    </Link>
  );
}
