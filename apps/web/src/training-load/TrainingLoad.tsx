import { useQuery } from '@tanstack/react-query';
import { ChartRangeSelector } from '../charts';
import { useState } from 'react';
import type { Day } from '../activities/time';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { m } from '../paraglide/messages.js';
import { loadViewQuery } from './functions';
import { LoadPanel } from './LoadPanel';
import { type LoadRange, rangeOf, ranges } from './model';

const rangeName: Record<LoadRange, () => string> = {
  '7d': m.chart_range_7d,
  '30d': m.chart_range_30d,
  '90d': m.chart_range_90d,
  '6w': m.load_range_6w,
  '1y': m.load_range_1y,
};

/** The training-load section of the endurance page: range picker, then the panel for the chosen range. */
export function TrainingLoadSection({ userId, today }: Readonly<{ userId: string; today: Day }>) {
  const [range, setRange] = useState<LoadRange>('90d');
  const { from, to } = rangeOf(range, today);
  const query = useQuery(loadViewQuery(userId, { from, to }));
  useAccountGuard([query.data]);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const view = typeof query.data === 'object' && query.data !== null ? query.data : undefined;
  return (
    <section aria-labelledby="load-title" aria-busy={view === undefined} className={`${box} flex flex-col gap-4 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="load-title" className="text-lead">
          {m.load_title()}
        </h2>
        <ChartRangeSelector
          label={m.load_range()}
          options={ranges.map((value) => ({ value, label: rangeName[value]() }))}
          value={range}
          onChange={setRange}
        />
      </div>
      {view !== undefined && (
        <LoadPanel
          key={JSON.stringify([userId, from, to, view.model, view.plannedLoads])}
          view={view}
          from={from}
          to={to}
        />
      )}
    </section>
  );
}
