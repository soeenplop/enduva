import type { ActivityTrainingLoad } from '@enduva/api-client';
import { box } from './ui';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { loadUnit } from '../training-load/LoadPanel';
import { formatThresholdValue } from '../training-load/thresholds-format';

const methodLabel = (method: string): string => {
  switch (method) {
    case 'trimp':
      return m.activity_load_method_trimp();
    case 'hrtss':
      return m.activity_load_method_hrtss();
    case 'rtss':
      return m.activity_load_method_rtss();
    case 'stss':
      return m.activity_load_method_stss();
    case 'srpe_if':
      return m.activity_load_method_srpe_if();
    default:
      return method;
  }
};

const thresholdLabel = (key: string): string => {
  switch (key) {
    case 'hrMax':
      return m.load_threshold_hr_max();
    case 'hrRest':
      return m.load_threshold_hr_rest();
    case 'lthr':
      return m.load_threshold_lthr();
    case 'thresholdSpeedMps':
      return m.load_threshold_pace();
    case 'cssMps':
      return m.load_threshold_css();
    default:
      return key;
  }
};

/**
 * Per-activity training-load transparency card (#699): displays the load value with its unit (`TRIMP` or `TSS`), the
 * method used, whether it is an estimate, and the exact thresholds that produced it, with a link to edit thresholds.
 */
export function ActivityLoadCard({ load }: Readonly<{ load?: ActivityTrainingLoad | undefined }>) {
  if (load === undefined) return null;
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const unit = loadUnit(load.model);

  const thresholdsSummary = load.thresholds
    .map((entry) => {
      const name = thresholdLabel(entry.key);
      const value = formatThresholdValue(entry.key, entry.value);
      return entry.isEstimate
        ? m.activity_load_threshold_item_estimated({ name, value })
        : m.activity_load_threshold_item({ name, value });
    })
    .join(', ');

  return (
    <section aria-labelledby="activity-load-title" className={`${box} flex flex-col gap-3 p-4 lg:p-6`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="activity-load-title" className="text-lead">
            {m.activity_load_title()}
          </h2>
          {load.value !== null && load.isEstimate && (
            <span className="rounded-pill bg-surface-muted px-2.5 py-0.5 text-caption font-semibold text-muted">
              {m.activity_load_estimate_badge()}
            </span>
          )}
        </div>
        <a href="/profile#thresholds" className="text-small font-semibold text-primary underline">
          {m.activity_load_manage_thresholds()}
        </a>
      </div>

      {load.value === null || load.method === null ? (
        <p className="text-body-md text-muted">{m.activity_load_unscored()}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="font-headline text-metric leading-tight font-bold text-primary tabular-nums">
              {`${number.format(load.value)} ${unit}`}
            </span>
            <span className="text-body-md text-muted">{methodLabel(load.method)}</span>
          </div>
          {thresholdsSummary !== '' && (
            <p className="text-small text-muted tabular-nums">
              {m.activity_load_thresholds_used({ values: thresholdsSummary })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
