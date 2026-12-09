import type { OverallAnalysis, OverallAnalysisList } from '@enduva/api-client';
import { createMemoryHistory } from '@tanstack/react-router';
import { createElement, isValidElement, useEffect, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverallAnalysisOutcome, OverallAnalysisRequestResult } from '../src/ai/overall.functions';
import { m } from '../src/paraglide/messages.js';

const { invalidateQueries, navigate, refetch, request, setQueryData, useQuery, header } = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  navigate: vi.fn(),
  refetch: vi.fn(),
  request: vi.fn(),
  setQueryData: vi.fn(),
  useQuery: vi.fn(),
  header: vi.fn(),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery,
  useQueryClient: () => ({ invalidateQueries, setQueryData }),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, hash, children }: { to: string; hash?: string; children: ReactNode }) =>
    createElement('a', { href: hash === undefined ? to : `${to}#${hash}` }, children),
  useNavigate: () => navigate,
  useRouter: () => ({ history }),
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: vi.fn(),
}));

vi.mock('../src/ai/overall.functions', () => ({ requestOverallAnalysis: request }));
vi.mock('../src/components/form', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/form')>()),
  useHydrated: () => true,
}));
vi.mock('../src/components/PageHeader', () => ({ PageHeader: header }));

const { OverallAnalysisPage } = await import('../src/ai/OverallAnalysis');
const userId = 'account';
const oldVersion: OverallAnalysis = { id: 'old', status: 'failed', requestedAt: '2026-12-08T10:00:00Z' };
const latestVersion: OverallAnalysis = { id: 'latest', status: 'failed', requestedAt: '2026-12-09T10:00:00Z' };
const generated: OverallAnalysis = { id: 'new', status: 'pending', requestedAt: '2026-12-09T11:00:00Z' };
const list: OverallAnalysisList = { availability: 'available', versions: [latestVersion, oldVersion] };
const listKey = ['ai', userId, 'overall', 'list'];
let history: ReturnType<typeof createMemoryHistory>;

function renderPage(detail: OverallAnalysisOutcome) {
  useQuery.mockReturnValueOnce({ data: list }).mockReturnValueOnce({ data: detail, refetch });
  return renderToStaticMarkup(createElement(OverallAnalysisPage, { userId, version: oldVersion.id }));
}

function generate() {
  const actions: unknown = header.mock.lastCall?.[0]?.actions;
  if (!isValidElement<{ onClick: () => void }>(actions)) throw new Error('Missing generate button');
  actions.props.onClick();
}

beforeEach(() => {
  vi.resetAllMocks();
  header.mockReturnValue(null);
  invalidateQueries.mockResolvedValue(undefined);
  history = createMemoryHistory({ initialEntries: ['/analysis?version=old'] });
});

describe('overall analysis page', () => {
  it.each([
    ['not_found', m.overall_analysis_version_unavailable(), m.endurance_retry()],
    ['consent_required', m.overall_analysis_health_consent(), 'href="/profile#consent-title"'],
  ] as const)('shows a terminal detail state and refreshes the list for %s', (detail, message, action) => {
    const html = renderPage(detail);
    for (const [effect] of vi.mocked(useEffect).mock.calls) effect();

    expect(html).toContain(message);
    expect(html).toContain(action);
    expect(html).not.toContain(m.overall_analysis_loading());
    expect(invalidateQueries).toHaveBeenCalledExactlyOnceWith({ queryKey: listKey });
  });

  it.each([
    ['during the request', '/profile'],
    ['during the list refresh', '/profile'],
    ['during the list refresh', '/analysis?version=latest'],
    ['during the list refresh', undefined],
  ])('checks the current location after generation %s (destination %s)', async (departure, destination) => {
    const response = Promise.withResolvers<OverallAnalysisRequestResult>();
    const refresh = Promise.withResolvers<void>();
    request.mockReturnValue(response.promise);
    invalidateQueries.mockReturnValue(refresh.promise);
    renderPage(oldVersion);

    generate();
    if (departure === 'during the request' && destination !== undefined) history.push(destination);
    response.resolve({ ok: true, analysis: generated });
    await vi.waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: listKey }));
    expect(navigate).not.toHaveBeenCalled();

    if (departure === 'during the list refresh' && destination !== undefined) history.push(destination);
    refresh.resolve();
    await refresh.promise;
    expect(setQueryData).toHaveBeenCalledWith(['ai', userId, 'overall', 'version', generated.id], generated);
    if (destination === undefined) {
      expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/analysis', search: {} });
    } else {
      expect(navigate).not.toHaveBeenCalled();
    }
  });
});
