import type { HeartRateZone, HeartRateZoneDistribution } from '@enduva/api-client';
import { m } from '../paraglide/messages.js';
import { formatClock } from './format';
import { box } from './ui';

const zoneName = (zone: number): string => {
  switch (zone) {
    case 1:
      return m.activity_hr_zone_1();
    case 2:
      return m.activity_hr_zone_2();
    case 3:
      return m.activity_hr_zone_3();
    case 4:
      return m.activity_hr_zone_4();
    case 5:
      return m.activity_hr_zone_5();
    default:
      return `Z${zone}`;
  }
};

const zoneBarClass = (zone: number): string => {
  switch (zone) {
    case 1:
      return 'bg-outline';
    case 2:
      return 'bg-primary-container';
    case 3:
      return 'bg-primary';
    case 4:
      return 'bg-accent';
    default:
      return 'bg-danger';
  }
};

/** Formats the inclusive/exclusive bpm range of one zone bucket. */
export function formatZoneRange(zone: Pick<HeartRateZone, 'minBpm' | 'maxBpm'>): string {
  const min = zone.minBpm === null ? null : String(Math.round(zone.minBpm));
  const max = zone.maxBpm === null ? null : String(Math.round(zone.maxBpm));
  if (min === null && max !== null) return m.activity_hr_zone_below({ max });
  if (min !== null && max !== null) return m.activity_hr_zone_range({ min, max });
  if (min !== null) return m.activity_hr_zone_above({ min });
  return '';
}

/** Human-readable explanation of which HR thresholds produced the zone boundaries. */
export function formatZoneBasis(distribution: HeartRateZoneDistribution): string {
  if (distribution.basis === 'custom') return m.activity_hr_zones_basis_custom();
  const hrMax = String(Math.round(distribution.hrMax));
  if (distribution.basis === 'hr_reserve' && distribution.hrRest !== null) {
    const hrRest = String(Math.round(distribution.hrRest));
    return distribution.isEstimate
      ? m.activity_hr_zones_basis_hrr_estimated({ hrMax, hrRest })
      : m.activity_hr_zones_basis_hrr({ hrMax, hrRest });
  }
  if (distribution.basis === 'max_hr') {
    return distribution.isEstimate
      ? m.activity_hr_zones_basis_max_hr_estimated({ hrMax })
      : m.activity_hr_zones_basis_max_hr({ hrMax });
  }
  return m.activity_hr_zones_basis_observed({ hrMax });
}

/**
 * Heart-rate zone distribution card for the activity detail page (task 1.11): five horizontal zone bars (Z1–Z5)
 * with bpm ranges, duration, percentage, dominant-zone highlight and transparent threshold basis.
 */
export function HeartRateZonesCard({ zones }: Readonly<{ zones?: HeartRateZoneDistribution | undefined }>) {
  const dominantZone =
    zones === undefined
      ? null
      : (zones.zones.reduce<HeartRateZone | null>(
          (best, current) =>
            current.seconds > 0 && (best === null || current.seconds > best.seconds) ? current : best,
          null,
        )?.zone ?? null);

  return (
    <section aria-labelledby="hr-zones-title" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="hr-zones-title" className="text-lead">
          {m.activity_hr_zones_title()}
        </h2>
        {zones !== undefined && <p className="text-small text-muted tabular-nums">{formatZoneBasis(zones)}</p>}
      </div>

      {zones === undefined ? (
        <p className="text-body-md text-muted">{m.activity_hr_zones_empty()}</p>
      ) : (
        <ol aria-label={m.activity_hr_zones_list_aria()} className="flex flex-col gap-3 tabular-nums">
          {zones.zones.map((bucket) => {
            const pct = Math.round(bucket.share * 100);
            const barWidth = bucket.seconds > 0 ? Math.max(2, Math.min(100, bucket.share * 100)) : 0;
            const isDominant = bucket.zone === dominantZone;
            const range = formatZoneRange(bucket);

            return (
              <li key={bucket.zone} className="flex flex-col gap-1 sm:grid sm:grid-cols-12 sm:items-center sm:gap-3">
                <div className="flex items-baseline justify-between gap-2 sm:col-span-4 sm:flex-col sm:gap-0">
                  <span className={`text-label font-semibold ${isDominant ? 'text-primary' : 'text-text'}`}>
                    {zoneName(bucket.zone)}
                  </span>
                  {range !== '' && <span className="text-caption text-muted">{range}</span>}
                </div>

                <div
                  aria-hidden="true"
                  className="h-2.5 w-full overflow-hidden rounded-pill bg-surface-strong sm:col-span-5"
                >
                  <div
                    className={`h-full rounded-pill ${zoneBarClass(bucket.zone)}`}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>

                <div className="flex items-baseline justify-end gap-2 text-small sm:col-span-3">
                  <span className={isDominant ? 'font-semibold text-primary' : 'text-text'}>
                    {formatClock(bucket.seconds)}
                  </span>
                  <span className="w-10 text-right text-muted">{pct}%</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
