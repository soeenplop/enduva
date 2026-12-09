import { createFileRoute, redirect } from '@tanstack/react-router';
import { OverallAnalysisPage } from '../ai/OverallAnalysis';
import { m } from '../paraglide/messages.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AnalysisSearch {
  /** An older version to show instead of the newest. */
  readonly version?: string;
}

/** The overall AI analysis and its versions (#520): signed in only. */
export const Route = createFileRoute('/analysis')({
  validateSearch: (search: Record<string, unknown>): AnalysisSearch => {
    const version = search['version'];
    return typeof version === 'string' && UUID.test(version) ? { version } : {};
  },
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  head: () => ({ meta: [{ title: `${m.overall_analysis_title()} · ${m.meta_title()}` }] }),
  component: AnalysisRoute,
});

function AnalysisRoute() {
  const { userId } = Route.useRouteContext();
  const { version } = Route.useSearch();
  return <OverallAnalysisPage userId={userId} version={version} />;
}
