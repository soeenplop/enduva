// Completion matching (task 4.1, ADR-0009): which planned session a newly written activity or strength workout
// completes. Pure: the API loads the open sessions around the day and writes the link.

/** A session can be done this many days after its planned day and still match (a missed session done the next day). */
export const MATCH_LATE_DAYS = 1;

/** An activity (endurance) or strength workout that may complete a planned session. */
export type Completion =
  | {
      readonly kind: 'activity';
      readonly sport: string;
      /** The local day it started (`YYYY-MM-DD`, in its own time zone). */
      readonly localDate: string;
      readonly durationS: number | null;
      readonly distanceM: number | null;
    }
  | {
      readonly kind: 'workout';
      readonly localDate: string;
      readonly durationS: number | null;
      readonly routineId: string | null;
    };

/** A planned session as matching sees it. */
export interface MatchableSession {
  readonly id: string;
  /** The day it is planned for (`YYYY-MM-DD`). */
  readonly date: string;
  readonly sortOrder: number;
  readonly kind: string;
  readonly sport: string | null;
  readonly status: string;
  /** Completed by an activity or workout already. */
  readonly linked: boolean;
  readonly targetDurationS: number | null;
  readonly targetDistanceM: number | null;
  readonly routineId: string | null;
}

/** Sports that count as the same for matching: a planned swim is done in the pool or open water. */
const SPORT_FAMILY: Readonly<Record<string, string>> = { swim_pool: 'swim', swim_open_water: 'swim' };
const family = (sport: string) => SPORT_FAMILY[sport] ?? sport;

/** A session still to do: `planned`, or `moved` to its current day. */
export const isOpenSessionStatus = (status: string): boolean => status === 'planned' || status === 'moved';

/** Whole days from `from` to `to` (`YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The first and last planned day a completion on `localDate` can match. */
export function matchWindow(localDate: string): { readonly from: string; readonly to: string } {
  const from = new Date(Date.parse(`${localDate}T00:00:00Z`) - MATCH_LATE_DAYS * 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: localDate };
}

/** Relative distance of `actual` from `target`; 0 without both. */
const deviation = (actual: number | null, target: number | null): number =>
  actual === null || target === null || target <= 0 ? 0 : Math.abs(actual - target) / target;

/**
 * Whether `completion` fits `session` regardless of its status and link: the matching kind (activity → endurance,
 * workout → strength; rest days never match) and sport (swims in the pool and open water count as one), planned for
 * the completion's local day or up to `MATCH_LATE_DAYS` before it, never a later day, so an extra session doesn't take
 * the next one's place.
 */
export function fitsSession(
  completion: Completion,
  session: Pick<MatchableSession, 'date' | 'kind' | 'sport'>,
): boolean {
  const late = daysBetween(session.date, completion.localDate);
  if (late < 0 || late > MATCH_LATE_DAYS) return false;
  return completion.kind === 'activity'
    ? session.kind === 'endurance' && session.sport !== null && family(session.sport) === family(completion.sport)
    : session.kind === 'strength';
}

/**
 * The session `completion` completes, or undefined: among the open, unlinked sessions it fits (`fitsSession`), the
 * same day first, then the exact sport, then the session's routine (workouts), then the closest planned duration and
 * distance, then the day's order.
 */
export function matchSession(completion: Completion, sessions: readonly MatchableSession[]): string | undefined {
  const ranked = sessions
    .filter((s) => isOpenSessionStatus(s.status) && !s.linked && fitsSession(completion, s))
    .map((s) => ({
      s,
      key: [
        daysBetween(s.date, completion.localDate),
        completion.kind === 'activity' && s.sport !== completion.sport ? 1 : 0,
        completion.kind === 'workout' && (s.routineId === null || s.routineId !== completion.routineId) ? 1 : 0,
        deviation(completion.durationS, s.targetDurationS) +
          (completion.kind === 'activity' ? deviation(completion.distanceM, s.targetDistanceM) : 0),
        s.sortOrder,
      ],
    }))
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i]! - b.key[i]!;
      return a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0;
    });
  return ranked[0]?.s.id;
}
