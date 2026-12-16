import type { WeeklySummary } from '@enduva/api-client';
import { addDays } from '../plan/week';

/** A day of the week after `summary`'s; none from the running week on, since later weeks hold no records yet. */
export const nextSummaryWeek = (summary: Pick<WeeklySummary, 'weekStart' | 'complete'>): string | undefined =>
  summary.complete ? addDays(summary.weekStart, 7) : undefined;
