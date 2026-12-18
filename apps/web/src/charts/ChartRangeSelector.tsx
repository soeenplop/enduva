export interface ChartRangeOption<T extends string | number> {
  readonly value: T;
  readonly label: string;
}

/**
 * Accessible range selector (`role="group"`, `aria-pressed`) shared across time-series charts.
 * Uses 44 px minimum touch targets and wraps cleanly down to 320 px viewports.
 */
export function ChartRangeSelector<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: Readonly<{
  label: string;
  options: readonly ChartRangeOption<T>[];
  value: T;
  onChange: (next: T) => void;
}>) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="min-h-11 rounded-md border border-border bg-surface px-3 text-label font-semibold text-text transition-colors hover:bg-surface-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-on-primary"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
