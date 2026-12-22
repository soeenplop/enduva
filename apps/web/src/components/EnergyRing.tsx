/** Decorative companion to the adjacent, localized calorie totals. */
export function EnergyRing({ value, goal }: Readonly<{ value: number; goal: number }>) {
  if (goal <= 0) return null;
  return (
    <svg aria-hidden="true" viewBox="0 0 42 42" className="size-12 shrink-0 -rotate-90 fill-none stroke-4">
      <circle cx="21" cy="21" r="18" className="stroke-surface-strong" />
      <circle
        cx="21"
        cy="21"
        r="18"
        pathLength="100"
        strokeLinecap="round"
        strokeDasharray="100"
        strokeDashoffset={100 - Math.max(0, Math.min(100, (value / goal) * 100))}
        className="stroke-primary motion-safe:transition-[stroke-dashoffset] motion-safe:duration-200"
      />
    </svg>
  );
}
