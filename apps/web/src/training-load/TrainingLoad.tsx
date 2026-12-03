import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Day } from '../activities/time';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { m } from '../paraglide/messages.js';
import { loadViewQuery } from './functions';
import { LoadPanel } from './LoadPanel';
import { type LoadRange, rangeOf, ranges } from './model';

const rangeName: Record<LoadRange, () => string> = {
  '6w': m.load_range_6w,
  '3m': m.load_range_3m,
  '1y': m.load_range_1y,
};

/** The training-load section of the endurance page: range picker, then the panel for the chosen range. */
export function TrainingLoadSection({ userId, today }: Readonly<{ userId: string; today: Day }>) {
  const [range, setRange] = useState<LoadRange>('3m');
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
        <div role="group" aria-label={m.load_range()} className="flex gap-1">
          {ranges.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={r === range}
              onClick={() => setRange(r)}
              className="min-h-11 rounded-md border border-border px-3 text-label font-semibold aria-pressed:bg-primary aria-pressed:text-on-primary"
            >
              {rangeName[r]()}
            </button>
          ))}
        </div>
      </div>
      {view !== undefined && <LoadPanel view={view} from={from} to={to} />}
    </section>
  );
}
