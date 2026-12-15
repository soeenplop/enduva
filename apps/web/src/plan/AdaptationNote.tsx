import type { PlanAdaptation } from '@enduva/api-client';
import { box } from '../activities/ui';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { targetLine } from './session';
import { dayLabel } from './week';

const ADAPTATION_REASONS: Readonly<Record<string, () => string>> = {
  missed_week: m.plan_adaptation_reason_missed_week,
  low_completion: m.plan_adaptation_reason_low_completion,
  high_rpe: m.plan_adaptation_reason_high_rpe,
  high_fatigue: m.plan_adaptation_reason_high_fatigue,
};

/** Why and how the week was eased (task 4.5): the reasons, the model's explanation if any, and the changed sessions. */
export function AdaptationNote({ adaptation }: Readonly<{ adaptation: PlanAdaptation }>) {
  const reasons = adaptation.reasons.flatMap((reason) => ADAPTATION_REASONS[reason]?.() ?? []);
  const percent = String(adaptation.volumePercent ?? 100);
  return (
    <section
      aria-labelledby={`adaptation-${adaptation.id}`}
      className={`${box} flex flex-col gap-2 border-primary p-4`}
    >
      <div className="flex items-center gap-2">
        <span className="text-primary">
          <Icon name="info" />
        </span>
        <h3 id={`adaptation-${adaptation.id}`} className="font-bold">
          {m.plan_adaptation_title()}
        </h3>
      </div>
      {adaptation.summary === null ? (
        reasons.map((reason) => <p key={reason}>{reason}</p>)
      ) : (
        <p>{adaptation.summary}</p>
      )}
      <p className="text-small text-muted">
        {adaptation.maxZone === null
          ? m.plan_adaptation_bounds({ percent })
          : m.plan_adaptation_bounds_zone({ percent, zone: String(adaptation.maxZone) })}
      </p>
      {adaptation.changes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-small font-semibold">{m.plan_adaptation_changes()}</summary>
          <ul className="mt-2 flex flex-col gap-1 text-small">
            {adaptation.changes.map((change) => (
              <li key={change.sessionId}>
                {m.plan_adaptation_change({
                  name: `${dayLabel(change.date, getLocale(), { weekday: 'short' })} ${change.title ?? ''}`.trim(),
                  before: targetLine(change.before),
                  after: targetLine(change.after),
                })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
