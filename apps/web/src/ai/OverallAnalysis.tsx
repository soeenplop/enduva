import type { OverallAnalysis, OverallAnalysisOutput } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { primaryButton, useHydrated } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  formatDay,
  formatVersionTime,
  type OverallRequestFeedback,
  overallListView,
  overallRequestFeedback,
  overallVersionView,
  selectedVersion,
} from './overall';
import { type OverallAnalysisRequestResult, requestOverallAnalysis } from './overall.functions';
import { overallAnalysisListQuery, overallAnalysisQuery } from './queries';

function ConsentHint({ text }: Readonly<{ text: string }>) {
  return (
    <p className={`${box} p-4 text-small text-muted`}>
      {text}{' '}
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}

/**
 * The overall AI analysis (#520): the selected version (the newest unless the URL names an older one) with its state
 * and trends, risks, focus and recommendations, a button to generate a new version, and the version history.
 */
export function OverallAnalysisPage({ userId, version }: Readonly<{ userId: string; version: string | undefined }>) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const hydrated = useHydrated();
  const listQuery = overallAnalysisListQuery(userId);
  const listResult = useQuery(listQuery);
  useAccountGuard([listResult.data], '/analysis');
  const list = overallListView(listResult.data);
  const versions = list.kind === 'list' ? list.versions : [];
  const selected = selectedVersion(versions, version);
  const selectedId = selected?.id;
  const selectedStatus = selected?.status;
  const versionResult = useQuery({
    ...overallAnalysisQuery(userId, selectedId ?? ''),
    enabled: selectedId !== undefined,
  });
  useAccountGuard([versionResult.data], '/analysis');
  const view = overallVersionView(versionResult.data);
  const [requesting, setRequesting] = useState(false);
  const [feedback, setFeedback] = useState<OverallRequestFeedback>(null);

  useEffect(() => {
    // The detail can detect a change before the list, which drives the history and generation button.
    const finished = selectedStatus === 'pending' && (view.kind === 'ready' || view.kind === 'failed');
    if (finished || view.kind === 'not_found' || view.kind === 'consent_required') {
      void queryClient.invalidateQueries({ queryKey: overallAnalysisListQuery(userId).queryKey });
    }
  }, [queryClient, userId, selectedId, selectedStatus, view.kind]);

  async function generate() {
    const startingLocation = router.history.location;
    setRequesting(true);
    setFeedback(null);
    const result = await requestOverallAnalysis({ data: { userId } }).catch((): OverallAnalysisRequestResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setRequesting(false);
    if (!result.ok && result.error === 'signed_out') {
      return window.location.assign(`/sign-in?redirect=${encodeURIComponent('/analysis')}`);
    }
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    if (result.ok) {
      queryClient.setQueryData(overallAnalysisQuery(userId, result.analysis.id).queryKey, result.analysis);
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
      if (version !== undefined && router.history.location === startingLocation) {
        await navigate({ to: '/analysis', search: {} });
      }
      return;
    }
    if (result.error !== 'quota_exceeded' && result.error !== 'unavailable') {
      // A missing consent or AI being off: the list now says why.
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
      return;
    }
    setFeedback(overallRequestFeedback(result));
  }

  const pending = versions.some((v) => v.status === 'pending');
  const actions =
    list.kind === 'list' && list.availability === 'available' ? (
      <button
        type="button"
        className={primaryButton}
        disabled={!hydrated || requesting || pending}
        onClick={() => void generate()}
      >
        {m.overall_analysis_generate()}
      </button>
    ) : undefined;

  return (
    <>
      <PageHeader
        id="overall-analysis-title"
        title={m.overall_analysis_title()}
        subtitle={m.overall_analysis_subtitle()}
        actions={actions}
      />
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
        {listResult.isError && <LoadError onRetry={() => void listResult.refetch()} />}
        {listResult.isPending && <p className="text-muted">{m.overall_analysis_loading()}</p>}
        {list.kind === 'health_consent_required' && <ConsentHint text={m.overall_analysis_health_consent()} />}
        {list.kind === 'list' && list.availability === 'not_configured' && (
          <p className={`${box} p-4 text-small text-muted`}>{m.overall_analysis_not_configured()}</p>
        )}
        {list.kind === 'list' && list.availability === 'ai_consent_required' && (
          <ConsentHint text={m.overall_analysis_ai_consent()} />
        )}
        {feedback !== null && (
          <p role="alert" className="text-small text-danger">
            {feedback === 'quota_exceeded' ? m.overall_analysis_quota() : m.overall_analysis_request_error()}
          </p>
        )}
        {list.kind === 'list' && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
            <section aria-labelledby="overall-analysis-version" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
              {selected === undefined ? (
                <>
                  <h2 id="overall-analysis-version" className="text-lead">
                    {m.overall_analysis_empty_title()}
                  </h2>
                  <p className="text-small text-muted">{m.overall_analysis_empty()}</p>
                </>
              ) : (
                <>
                  <h2 id="overall-analysis-version" className="text-lead">
                    {m.overall_analysis_version_title({ time: formatVersionTime(selected.requestedAt, getLocale()) })}
                  </h2>
                  {selected.id !== versions[0]?.id && (
                    <p className="text-small text-muted">
                      {m.overall_analysis_older()}{' '}
                      <Link to="/analysis" className="font-semibold text-primary underline">
                        {m.overall_analysis_show_latest()}
                      </Link>
                    </p>
                  )}
                  <VersionBody
                    view={view}
                    loadError={versionResult.isError}
                    onRetry={() => void versionResult.refetch()}
                  />
                </>
              )}
            </section>
            <History versions={versions} selectedId={selectedId} />
          </div>
        )}
      </div>
    </>
  );
}

function VersionBody({
  view,
  loadError,
  onRetry,
}: Readonly<{ view: ReturnType<typeof overallVersionView>; loadError: boolean; onRetry: () => void }>) {
  if (view.kind === 'consent_required') return <ConsentHint text={m.overall_analysis_health_consent()} />;
  if (view.kind === 'not_found')
    return <LoadError onRetry={onRetry} message={m.overall_analysis_version_unavailable()} />;
  if (loadError) return <LoadError onRetry={onRetry} />;
  if (view.kind === 'hidden') return <p className="text-small text-muted">{m.overall_analysis_loading()}</p>;
  if (view.kind === 'pending') {
    return (
      <p role="status" className="text-small text-muted">
        {m.overall_analysis_pending()}
      </p>
    );
  }
  if (view.kind === 'failed') return <p className="text-small text-danger">{m.overall_analysis_failed()}</p>;
  const { output, analysis } = view;
  const locale = getLocale();
  return (
    <>
      <Output output={output} />
      <footer className="flex flex-col gap-1 border-t border-border pt-3 text-caption text-muted">
        {analysis.window !== undefined && (
          <p>
            {m.overall_analysis_window({
              from: formatDay(analysis.window.from, locale),
              to: formatDay(analysis.window.to, locale),
            })}
          </p>
        )}
        <p>{m.overall_analysis_ai_note()}</p>
      </footer>
    </>
  );
}

function Points({ items, empty }: Readonly<{ items: readonly string[]; empty: string }>) {
  if (items.length === 0) return <p className="text-small text-muted">{empty}</p>;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-body-md">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

function Part({ id, title, children }: Readonly<{ id: string; title: string; children: React.ReactNode }>) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-label font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Output({ output }: Readonly<{ output: OverallAnalysisOutput }>) {
  return (
    <>
      <Part id="overall-assessment" title={m.overall_analysis_assessment()}>
        <p className="text-body-md whitespace-pre-line text-pretty">{output.assessment}</p>
      </Part>
      <Part id="overall-risks" title={m.overall_analysis_risks()}>
        <Points items={output.risks} empty={m.overall_analysis_no_risks()} />
      </Part>
      <Part id="overall-focus" title={m.overall_analysis_focus()}>
        <p className="text-body-md whitespace-pre-line text-pretty">{output.focus}</p>
      </Part>
      <Part id="overall-training" title={m.overall_analysis_training()}>
        <Points items={output.training} empty={m.overall_analysis_no_training()} />
      </Part>
      <Part id="overall-nutrition" title={m.overall_analysis_nutrition()}>
        <Points items={output.nutrition} empty={m.overall_analysis_no_nutrition()} />
      </Part>
    </>
  );
}

const statusLabel: Record<OverallAnalysis['status'], () => string> = {
  pending: m.overall_analysis_status_pending,
  ready: m.overall_analysis_status_ready,
  failed: m.overall_analysis_status_failed,
};

function History({
  versions,
  selectedId,
}: Readonly<{ versions: readonly OverallAnalysis[]; selectedId?: string | undefined }>) {
  const locale = getLocale();
  return (
    <section aria-labelledby="overall-analysis-history" className={`${box} flex flex-col gap-3 p-4`}>
      <h2 id="overall-analysis-history" className="text-lead">
        {m.overall_analysis_history()}
      </h2>
      {versions.length === 0 ? (
        <p className="text-small text-muted">{m.overall_analysis_history_empty()}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {versions.map((v) => {
            const current = v.id === selectedId;
            const meta = [v.model, v.prompt].filter((part) => part !== undefined).join(' · ');
            return (
              <li key={v.id}>
                <Link
                  to="/analysis"
                  search={{ version: v.id }}
                  aria-current={current ? 'page' : undefined}
                  className={`flex flex-col rounded-md px-3 py-2 hover:bg-surface-muted ${current ? 'bg-surface-muted font-semibold' : ''}`}
                >
                  <span className="text-small">{formatVersionTime(v.requestedAt, locale)}</span>
                  <span className="text-caption text-muted">
                    {v.status === 'ready' && meta !== '' ? meta : statusLabel[v.status]()}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
