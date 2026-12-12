import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { type AnalysisRequestFeedback, analysisView, requestFeedback } from './analysis';
import type { ActivityAnalysisRequestResult } from './analysis.functions';
import type { activityAnalysisQuery } from './queries';
import { box } from './ui';

function ConsentHint({ text }: Readonly<{ text: string }>) {
  return (
    <p className="text-small text-muted">
      {text}{' '}
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}

/** The analysis query of an activity or a workout; both share one shape and poll while pending. */
export type AnalysisQuery = ReturnType<typeof activityAnalysisQuery>;

/**
 * The post-session AI analysis of an activity (task 1.9b) or a strength workout (#520): the text once ready, "being
 * written" while the worker runs (polled), or a button to request it. Quiet hints when AI is off on the server or the
 * AI coach consent is missing. `path` is the page to come back to after signing in again.
 */
export function AnalysisCard({
  query,
  request: send,
  path,
}: Readonly<{ query: AnalysisQuery; request: () => Promise<ActivityAnalysisRequestResult>; path: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const view = analysisView(useQuery(query).data);
  const [requesting, setRequesting] = useState(false);
  const [feedback, setFeedback] = useState<AnalysisRequestFeedback>(null);

  async function request() {
    setRequesting(true);
    setFeedback(null);
    const result = await send().catch((): ActivityAnalysisRequestResult => ({ ok: false, error: 'unavailable' }));
    setRequesting(false);
    if (!result.ok && result.error === 'signed_out') {
      return window.location.assign(`/sign-in?redirect=${encodeURIComponent(path)}`);
    }
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    if (result.ok) {
      queryClient.setQueryData(query.queryKey, result.analysis);
      return;
    }
    if (result.error === 'ai_consent_required' || result.error === 'not_configured') {
      // The state now says why; show that hint instead of an error.
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
      return;
    }
    setFeedback(requestFeedback(result));
  }

  if (view.kind === 'hidden') return null;

  const button = (label: string) => (
    <button type="button" className={secondaryButton} disabled={!hydrated || requesting} onClick={() => void request()}>
      {label}
    </button>
  );

  return (
    <section aria-labelledby="activity-analysis-title" className={`${box} flex flex-col gap-3 p-4 lg:p-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="activity-analysis-title" className="text-lead">
          {m.activity_analysis_title()}
        </h2>
        {view.kind === 'ready' && button(m.activity_analysis_regenerate())}
        {view.kind === 'none' && button(m.activity_analysis_request())}
        {view.kind === 'failed' && button(m.activity_analysis_retry())}
      </div>

      {view.kind === 'ready' && (
        <>
          <p className="text-body-md whitespace-pre-line text-pretty">{view.text}</p>
          <p className="text-caption text-muted">{m.activity_analysis_ai_note()}</p>
        </>
      )}
      {view.kind === 'pending' && (
        <p role="status" className="text-small text-muted">
          {m.activity_analysis_pending()}
        </p>
      )}
      {view.kind === 'none' && <p className="text-small text-muted">{m.activity_analysis_none()}</p>}
      {view.kind === 'failed' && <p className="text-small text-danger">{m.activity_analysis_failed()}</p>}
      {view.kind === 'not_configured' && (
        <p className="text-small text-muted">{m.activity_analysis_not_configured()}</p>
      )}
      {view.kind === 'ai_consent_required' && <ConsentHint text={m.activity_analysis_ai_consent()} />}
      {view.kind === 'health_consent_required' && <ConsentHint text={m.activity_analysis_health_consent()} />}

      {feedback !== null && (
        <p role="alert" className="text-small text-danger">
          {feedback === 'quota_exceeded' ? m.activity_analysis_quota() : m.activity_analysis_request_error()}
        </p>
      )}
    </section>
  );
}
