import type { Activity } from '@enduva/api-client';
import { useMemo, useState } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { buildLapRows, buildSplitRows, type SplitInput } from './charts';
import { formatClock, formatDistance, formatSpeedForSport, paceUnitM } from './format';
import type { ActivitySport } from './model';
import { box } from './ui';

/** Splits (1 km) and device/pool laps table. Shows a view switch when both exist. */
export function SplitsTable({
  splits,
  laps,
  sport,
  showHeartRate = true,
}: Readonly<{
  splits: readonly SplitInput[];
  laps: readonly Activity['laps'][number][];
  sport: ActivitySport;
  showHeartRate?: boolean;
}>) {
  const locale = getLocale();
  const hasSplits = splits.length > 0;
  const hasLaps = laps.length > 0;
  const [mode, setMode] = useState<'splits' | 'laps'>(hasSplits ? 'splits' : 'laps');
  const activeMode = hasSplits && hasLaps ? mode : hasSplits ? 'splits' : 'laps';

  const rows = useMemo(
    () => (activeMode === 'splits' ? buildSplitRows(splits) : buildLapRows(laps)),
    [activeMode, splits, laps],
  );
  const isRide = paceUnitM(sport) === null;
  const heading = activeMode === 'splits' ? m.activity_splits_title() : m.activity_laps_title();

  return (
    <section aria-labelledby="activity-splits-title" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="activity-splits-title" className="text-lead">
          {heading}
        </h2>
        {hasSplits && hasLaps && (
          <div className="inline-flex rounded-md border border-border bg-surface-muted p-0.5 text-caption font-semibold">
            <button
              type="button"
              aria-pressed={activeMode === 'splits'}
              onClick={() => setMode('splits')}
              className={`rounded-sm px-3 py-1 ${activeMode === 'splits' ? 'bg-surface text-primary' : 'text-muted hover:text-text'}`}
            >
              {m.activity_splits_tab()}
            </button>
            <button
              type="button"
              aria-pressed={activeMode === 'laps'}
              onClick={() => setMode('laps')}
              className={`rounded-sm px-3 py-1 ${activeMode === 'laps' ? 'bg-surface text-primary' : 'text-muted hover:text-text'}`}
            >
              {m.activity_laps_tab()}
            </button>
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">
          {m.activity_splits_empty()}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border text-caption font-semibold text-muted">
                <th scope="col" className="py-2 pr-3">
                  {m.activity_splits_col_index()}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {m.activity_splits_col_distance()}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {m.activity_splits_col_time()}
                </th>
                <th scope="col" className="py-2 pr-3">
                  {isRide ? m.activity_splits_col_speed() : m.activity_splits_col_pace()}
                </th>
                {showHeartRate && (
                  <th scope="col" className="py-2 text-right">
                    {m.activity_splits_col_hr()}
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-body-md tabular-nums">
              {rows.map((row) => {
                const paceText =
                  row.speedMpsValue !== null ? formatSpeedForSport(row.speedMpsValue, sport, locale) : null;
                return (
                  <tr key={row.key}>
                    <td className="py-2 pr-3 font-semibold text-muted">{row.index}</td>
                    <td className="py-2 pr-3">
                      {row.distanceM === null ? '—' : formatDistance(row.distanceM, locale, sport)}
                    </td>
                    <td className="py-2 pr-3">{formatClock(row.durationS)}</td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-3">
                        <span className={`min-w-[5.5rem] ${row.isFastest ? 'font-semibold text-primary' : ''}`}>
                          {paceText ?? '—'}
                        </span>
                        {row.barPercent !== null && (
                          <span
                            aria-hidden="true"
                            className="hidden h-2 w-24 overflow-hidden rounded-pill bg-surface-strong sm:inline-block"
                          >
                            <span
                              className={`block h-full rounded-pill ${row.isFastest ? 'bg-primary' : 'bg-primary-container'}`}
                              style={{ width: `${row.barPercent}%` }}
                            />
                          </span>
                        )}
                      </div>
                    </td>
                    {showHeartRate && (
                      <td className="py-2 text-right">
                        {row.avgHeartRate === null ? '—' : `${Math.round(row.avgHeartRate)} bpm`}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
