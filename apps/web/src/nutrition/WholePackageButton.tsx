import { m } from '../paraglide/messages.js';
import { isWholePackage, type LoggableFood, type Portion, wholePackage } from './diary';
import { formatAmount } from './ui';

/**
 * One tap logs the whole package, can or jar (issue #676): it switches the unit to the food's `package` serving with a
 * count of 1. Rendered only when the food knows its package size.
 */
export function WholePackageButton({
  food,
  unit,
  count,
  onSelect,
}: Readonly<{
  food: Pick<LoggableFood, 'servings' | 'basis'>;
  unit: Portion['unit'];
  count: number | undefined;
  onSelect: () => void;
}>) {
  const whole = wholePackage(food);
  if (whole === undefined) return null;
  const active = isWholePackage(unit, count);
  return (
    <button
      type="button"
      aria-pressed={active}
      className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-md border border-border bg-surface px-4 font-semibold hover:bg-surface-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-on-primary"
      onClick={onSelect}
    >
      {m.diary_whole_package()}
      <span className="tabular-nums font-normal">{`${formatAmount(whole.amount, 'g')} ${food.basis}`}</span>
    </button>
  );
}
