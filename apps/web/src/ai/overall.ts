import type { OverallAnalysis, OverallAnalysisList, OverallAnalysisOutput } from '@enduva/api-client';
import type {
  OverallAnalysisListOutcome,
  OverallAnalysisOutcome,
  OverallAnalysisRequestResult,
} from './overall.functions';

/** What the page shows for the list. `hidden` renders nothing (loading, signed out, another account). */
export type OverallListView =
  | { kind: 'hidden' }
  | { kind: 'health_consent_required' }
  | { kind: 'list'; availability: OverallAnalysisList['availability']; versions: readonly OverallAnalysis[] };

export function overallListView(outcome: OverallAnalysisListOutcome | undefined): OverallListView {
  if (outcome === undefined || outcome === null || outcome === 'account_changed') return { kind: 'hidden' };
  if (outcome === 'consent_required') return { kind: 'health_consent_required' };
  return { kind: 'list', availability: outcome.availability, versions: outcome.versions };
}

/** The version to show: the one in the URL if it is still listed, else the newest. */
export function selectedVersion(versions: readonly OverallAnalysis[], requested: string | undefined) {
  return versions.find((version) => version.id === requested) ?? versions[0];
}

/** What the page shows for the selected version. */
export type OverallVersionView =
  | { kind: 'hidden' }
  | { kind: 'not_found' }
  | { kind: 'consent_required' }
  | { kind: 'pending' }
  | { kind: 'failed' }
  | { kind: 'ready'; output: OverallAnalysisOutput; analysis: OverallAnalysis };

export function overallVersionView(outcome: OverallAnalysisOutcome | undefined): OverallVersionView {
  if (outcome === 'not_found' || outcome === 'consent_required') return { kind: outcome };
  if (typeof outcome !== 'object' || outcome === null) return { kind: 'hidden' };
  if (outcome.status === 'pending') return { kind: 'pending' };
  if (outcome.status === 'ready' && outcome.output !== undefined) {
    return { kind: 'ready', output: outcome.output, analysis: outcome };
  }
  return { kind: 'failed' };
}

/** Poll every few seconds while the worker writes it; stop once it's done. */
export const OVERALL_POLL_MS = 4_000;

export function overallListPollInterval(outcome: OverallAnalysisListOutcome | undefined): number | false {
  return typeof outcome === 'object' && outcome !== null && outcome.versions.some((v) => v.status === 'pending')
    ? OVERALL_POLL_MS
    : false;
}

export function overallVersionPollInterval(outcome: OverallAnalysisOutcome | undefined): number | false {
  return typeof outcome === 'object' && outcome !== null && outcome.status === 'pending' ? OVERALL_POLL_MS : false;
}

/** The message for a refused request; a missing consent or AI being off shows through the list instead. */
export type OverallRequestFeedback = 'quota_exceeded' | 'request_failed' | null;

export function overallRequestFeedback(result: OverallAnalysisRequestResult): OverallRequestFeedback {
  if (result.ok) return null;
  if (result.error === 'quota_exceeded') return 'quota_exceeded';
  return 'request_failed';
}

/** A version's timestamp in the user's locale, e.g. "9 Dec 2026, 14:05". */
export function formatVersionTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** A local day (`YYYY-MM-DD`) in the user's locale, without shifting it through a time zone. */
export function formatDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}
