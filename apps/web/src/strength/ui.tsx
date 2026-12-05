import { m } from '../paraglide/messages.js';

export const dangerButton =
  'inline-flex items-center justify-center rounded-md bg-danger px-4 py-2 font-semibold text-surface disabled:cursor-not-allowed disabled:opacity-60';

/** Marks the user's own exercise among the library's (strength is the `secondary` data colour). */
export function CustomBadge() {
  return (
    <span className="shrink-0 rounded-pill border border-secondary px-2 text-caption leading-5 font-semibold text-secondary">
      {m.exercise_custom()}
    </span>
  );
}
