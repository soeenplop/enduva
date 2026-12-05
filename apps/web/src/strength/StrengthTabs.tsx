import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';

const tab =
  'flex min-h-11 items-center rounded-md border border-transparent px-4 font-semibold text-muted hover:bg-surface-strong hover:text-text';

/** The strength section's pages. */
export function StrengthTabs() {
  return (
    <nav aria-label={m.strength_tabs()} className="mx-auto flex w-full max-w-4xl flex-wrap gap-2">
      {(
        [
          ['/strength/workouts', m.workouts_title()],
          ['/strength/routines', m.routines_title()],
          ['/strength/exercises', m.exercises_title()],
        ] as const
      ).map(([to, label]) => (
        <Link
          key={to}
          to={to}
          className={tab}
          activeProps={{ className: 'border-border! bg-surface! text-primary!', 'aria-current': 'page' }}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
