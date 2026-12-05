import type { ActivityAnalysisOutcome, ActivityAnalysisRequestResult } from './analysis.functions';

/** What the AI analysis section shows. `hidden` renders nothing (loading, signed out, another account, gone). */
export type AnalysisView =
  | { kind: 'hidden' }
  | { kind: 'ready'; text: string }
  | { kind: 'pending' }
  | { kind: 'none' }
  | { kind: 'failed' }
  | { kind: 'not_configured' }
  | { kind: 'ai_consent_required' }
  | { kind: 'health_consent_required' };

/** Maps the API state (`GET /v1/activities/{id}/analysis`) to the section's view. */
export function analysisView(outcome: ActivityAnalysisOutcome | undefined): AnalysisView {
  if (outcome === undefined || outcome === null || outcome === 'account_changed' || outcome === 'not_found') {
    return { kind: 'hidden' };
  }
  if (outcome === 'consent_required') return { kind: 'health_consent_required' };
  switch (outcome.status) {
    case 'ready':
      return outcome.text === undefined ? { kind: 'failed' } : { kind: 'ready', text: outcome.text };
    case 'pending':
      return { kind: 'pending' };
    case 'none':
      return { kind: 'none' };
    case 'failed':
      return { kind: 'failed' };
    case 'unavailable':
      return outcome.reason === 'ai_consent_required' ? { kind: 'ai_consent_required' } : { kind: 'not_configured' };
  }
}

/** Poll every few seconds while the worker writes it; stop once it's done. */
export const ANALYSIS_POLL_MS = 4_000;

export function analysisPollInterval(outcome: ActivityAnalysisOutcome | undefined): number | false {
  return typeof outcome === 'object' && outcome !== null && outcome.status === 'pending' ? ANALYSIS_POLL_MS : false;
}

/** The message for a refused request; a missing consent or AI being off shows through the state instead. */
export type AnalysisRequestFeedback = 'quota_exceeded' | 'request_failed' | null;

export function requestFeedback(result: ActivityAnalysisRequestResult): AnalysisRequestFeedback {
  if (result.ok) return null;
  if (result.error === 'quota_exceeded') return 'quota_exceeded';
  return 'request_failed';
}
