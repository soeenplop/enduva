import type { ProfileGoal } from '@enduva/api-client';
import { m } from '../paraglide/messages.js';

export const goalOptions: readonly { goal: ProfileGoal; label: () => string }[] = [
  { goal: 'endurance', label: m.goal_endurance },
  { goal: 'strength', label: m.goal_strength },
  { goal: 'weight_loss', label: m.goal_weight_loss },
  { goal: 'general_fitness', label: m.goal_general_fitness },
];

/** The checked goals of a form with a `GoalsField`, in the options' order. */
export const formGoals = (form: FormData): ProfileGoal[] =>
  goalOptions.map(({ goal }) => goal).filter((goal) => form.getAll('goals').includes(goal));

/** Checkboxes named `goals`, any number of them checked. */
export function GoalsField({ defaultGoals }: Readonly<{ defaultGoals: readonly ProfileGoal[] }>) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-semibold">{m.profile_goals()}</legend>
      {goalOptions.map(({ goal, label }) => (
        <label key={goal} className="flex items-center gap-2">
          <input type="checkbox" name="goals" value={goal} defaultChecked={defaultGoals.includes(goal)} />
          {label()}
        </label>
      ))}
    </fieldset>
  );
}
