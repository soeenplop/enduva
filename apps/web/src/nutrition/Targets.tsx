import type { NutritionTargetInput } from '@enduva/api-client';
import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';

/** What the targets still need, each with a link to where it is given. */
export function MissingInputs({ missing }: Readonly<{ missing: readonly NutritionTargetInput[] }>) {
  if (missing.length === 0) return null;
  const link = 'font-semibold text-primary underline';
  return (
    <div role="status" className="rounded-md border border-border bg-surface-muted p-3 text-small">
      <p>{m.targets_missing()}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {missing.map((input) => (
          <li key={input} data-missing={input}>
            {input === 'goal' ? (
              <Link to="/nutrition/goal" className={link}>
                {m.targets_missing_goal()}
              </Link>
            ) : input === 'weight' ? (
              <Link to="/nutrition/weight" className={link}>
                {m.targets_missing_weight()}
              </Link>
            ) : (
              <Link to="/profile" hash="details-title" className={link}>
                {input === 'birth_date' ? m.targets_missing_birth_date() : m.targets_missing_height()}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
