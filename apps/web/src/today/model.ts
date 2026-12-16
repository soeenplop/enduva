import type { PlannedSession, WorkoutSummary } from '@enduva/api-client';
import { formBands, type FormState, formState as domainFormState, type LoadModel } from '@enduva/domain';
import type { ActivityRow } from '../activities/model';
import { addDays, type Day } from '../activities/time';

// Data shaping for the daily overview (#674): today's planned sessions, the week's training days, the macro shares and
// the recent sessions, from what the other pages already load. Pure functions, unit-tested.

/** Today's endurance and strength sessions of the active plans, in their order; rest days are left out. */
export function todaysSessions(
  sessions: readonly PlannedSession[],
  today: Day,
): { endurance: PlannedSession[]; strength: PlannedSession[] } {
  const ofToday = sessions.filter((s) => s.date === today).sort((a, b) => a.sortOrder - b.sortOrder);
  return {
    endurance: ofToday.filter((s) => s.kind === 'endurance'),
    strength: ofToday.filter((s) => s.kind === 'strength'),
  };
}

export type { FormState } from '@enduva/domain';

/**
 * The known load model of a response's open `loadModel` (ADR-0008); an unknown one reads as the TRIMP^exp default,
 * the larger scale, so a new model never makes the form look worse than it is.
 */
export function knownLoadModel(model: string): LoadModel {
  return model === 'tss' ? 'tss' : 'trimp';
}

/** How the form (TSB) reads on the user's model: TSS fresh above +5 and fatigued below −10, TRIMP^exp × 1.75. */
export function formState(tsb: number, model: string): FormState {
  return domainFormState(tsb, formBands(knownLoadModel(model)));
}

export interface MomentumDay {
  readonly day: Day;
  /** At least one activity or strength workout started that day. */
  readonly trained: boolean;
  readonly isToday: boolean;
  readonly isFuture: boolean;
}

/** The seven days from `weekStart`, each with whether a session started on it (`trainingDays`, local days). */
export function weekMomentum(trainingDays: readonly Day[], weekStart: Day, today: Day): MomentumDay[] {
  const trained = new Set(trainingDays);
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(weekStart, i);
    return { day, trained: trained.has(day), isToday: day === today, isFuture: day > today };
  });
}

/** The share of `target` that `value` reaches, 0–100; 0 without a positive target. */
export function share(value: number | undefined, target: number | undefined): number {
  if (target === undefined || target <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((value ?? 0) / target) * 100)));
}

export type RecentSession =
  | { readonly kind: 'activity'; readonly id: string; readonly startedAt: string; readonly activity: ActivityRow }
  | { readonly kind: 'workout'; readonly id: string; readonly startedAt: string; readonly workout: WorkoutSummary };

/** Activities and strength workouts merged, newest first, at most `limit`. */
export function recentSessions(
  activities: readonly ActivityRow[],
  workouts: readonly WorkoutSummary[],
  limit = 5,
): RecentSession[] {
  const merged: RecentSession[] = [
    ...activities.map((activity) => ({
      kind: 'activity' as const,
      id: activity.id,
      startedAt: activity.startedAt,
      activity,
    })),
    ...workouts.map((workout) => ({ kind: 'workout' as const, id: workout.id, startedAt: workout.startedAt, workout })),
  ];
  return merged.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, limit);
}

/**
 * When the newest Apple Health activity among `activities` reached the server, or undefined without one. The server
 * records no Apple Health sync of its own (a catch-up without new workouts never reaches it), so the latest import
 * stands in for it.
 */
export function lastHealthImport(activities: readonly Pick<ActivityRow, 'source' | 'createdAt'>[]): string | undefined {
  let latest: string | undefined;
  for (const { source, createdAt } of activities) {
    if (source === 'healthkit' && (latest === undefined || Date.parse(createdAt) > Date.parse(latest)))
      latest = createdAt;
  }
  return latest;
}
