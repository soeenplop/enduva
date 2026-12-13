import type { WorkoutAnalysis } from '@enduva/api-client';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityAnalysisOutcome, ActivityAnalysisRequestResult } from '../src/activities/analysis.functions';
import { m } from '../src/paraglide/messages.js';

const { direct, getWorkoutAnalysisState, invalidateQueries, setQueryData, setState, useQuery } = vi.hoisted(() => ({
  direct: { on: false },
  getWorkoutAnalysisState: vi.fn(),
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
  setState: vi.fn(),
  useQuery: vi.fn(),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery,
  useQueryClient: () => ({ invalidateQueries, setQueryData }),
}));

// Outside a render (see `click`), `useState` hands out its initial value and a spy setter.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const useState = (initial: unknown) => (direct.on ? [initial, setState] : react.useState(initial));
  return { ...react, default: react, useState };
});

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, hash, children }: { to: string; hash?: string; children: ReactNode }) =>
    createElement('a', { href: hash === undefined ? to : `${to}#${hash}` }, children),
}));

vi.mock('../src/activities/analysis.functions', () => ({ getWorkoutAnalysisState }));
vi.mock('../src/components/form', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/form')>()),
  useHydrated: () => true,
}));

const { AnalysisCard } = await import('../src/activities/AnalysisCard');
const { workoutAnalysisQuery } = await import('../src/strength/queries');
const { ANALYSIS_POLL_MS } = await import('../src/activities/analysis');

const userId = '6f1c1b2e-6c1a-4d8e-9c33-0a4c1f0b9e11';
const workoutId = '0b7f1d5e-3f0c-4e57-8b1d-6a2e9f4c7d20';
const path = `/strength/workouts/${workoutId}`;
const query = workoutAnalysisQuery(userId, workoutId);

function props(request = vi.fn<() => Promise<ActivityAnalysisRequestResult>>()) {
  return { query, request, path };
}

/** The card's markup, with apostrophes unescaped so messages compare as written. */
function render(outcome: ActivityAnalysisOutcome | undefined) {
  useQuery.mockReturnValue({ data: outcome });
  return renderToStaticMarkup(createElement(AnalysisCard, props())).replaceAll('&#x27;', "'");
}

/** Calls the card as a plain function (with `useState` stubbed) to reach its button's handler. */
async function click(outcome: ActivityAnalysisOutcome, request: () => Promise<ActivityAnalysisRequestResult>) {
  useQuery.mockReturnValue({ data: outcome });
  direct.on = true;
  const tree = AnalysisCard({ query, request, path });
  direct.on = false;
  const button = findButton(tree);
  if (button === null) throw new Error('Missing request button');
  button.props.onClick();
  await vi.waitFor(() => expect(setState).toHaveBeenCalledWith(false));
}

function findButton(node: ReactNode): ReactElement<{ onClick: () => void }> | null {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = findButton(child);
      if (found !== null) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === 'button') return node as ReactElement<{ onClick: () => void }>;
  return findButton(node.props.children);
}

const analysis = (fields: Partial<WorkoutAnalysis> & Pick<WorkoutAnalysis, 'status'>): WorkoutAnalysis => fields;
const assign = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  invalidateQueries.mockResolvedValue(undefined);
  vi.stubGlobal('window', { location: { assign, reload: vi.fn() } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workout analysis query', () => {
  it('reads the workout’s analysis under the workouts key and polls only while pending', async () => {
    expect(query.queryKey).toEqual(['workouts', userId, 'analysis', workoutId]);
    getWorkoutAnalysisState.mockResolvedValue(analysis({ status: 'none' }));
    const queryFn = query.queryFn as () => Promise<unknown>;
    await expect(queryFn()).resolves.toEqual({ status: 'none' });
    expect(getWorkoutAnalysisState).toHaveBeenCalledWith({ data: { userId, workoutId } });

    const interval = query.refetchInterval as unknown as (q: { state: { data: ActivityAnalysisOutcome } }) => unknown;
    const withData = (data: ActivityAnalysisOutcome) => ({ state: { data } });
    expect(interval(withData(analysis({ status: 'pending' })))).toBe(ANALYSIS_POLL_MS);
    expect(interval(withData(analysis({ status: 'ready', text: 'Solid session.' })))).toBe(false);
  });
});

describe('analysis card on a workout', () => {
  it('shows the text with the AI note and a regenerate button when ready', () => {
    const html = render(analysis({ status: 'ready', text: 'Solid bench volume.' }));
    expect(html).toContain(m.activity_analysis_title());
    expect(html).toContain('Solid bench volume.');
    expect(html).toContain(m.activity_analysis_ai_note());
    expect(html).toContain(m.activity_analysis_regenerate());
    expect(html).toContain('aria-labelledby="activity-analysis-title"');
  });

  it.each([
    [analysis({ status: 'pending' }), m.activity_analysis_pending()],
    [analysis({ status: 'none' }), m.activity_analysis_none()],
    [analysis({ status: 'failed' }), m.activity_analysis_failed()],
    [analysis({ status: 'unavailable', reason: 'not_configured' }), m.activity_analysis_not_configured()],
  ] as const)('shows the %j state', (outcome, message) => {
    expect(render(outcome)).toContain(message);
  });

  it('announces the pending state politely', () => {
    expect(render(analysis({ status: 'pending' }))).toContain('role="status"');
  });

  it.each([
    [analysis({ status: 'unavailable', reason: 'ai_consent_required' }), m.activity_analysis_ai_consent()],
    ['consent_required' as const, m.activity_analysis_health_consent()],
  ])('links a missing consent to the consent settings', (outcome, message) => {
    const html = render(outcome);
    expect(html).toContain(message);
    expect(html).toContain('href="/profile#consent-title"');
  });

  it('renders nothing while loading or when the workout is gone', () => {
    expect(render(undefined)).toBe('');
    expect(render('not_found')).toBe('');
  });

  it('stores a queued analysis under the workout’s key', async () => {
    const pending = analysis({ status: 'pending' });
    const request = vi.fn().mockResolvedValue({ ok: true, analysis: pending });
    await click(analysis({ status: 'ready', text: 'Old.' }), request);
    expect(request).toHaveBeenCalledOnce();
    expect(setQueryData).toHaveBeenCalledWith(query.queryKey, pending);
  });

  it('says when today’s quota is used up', async () => {
    const request = vi.fn().mockResolvedValue({ ok: false, error: 'quota_exceeded' });
    await click(analysis({ status: 'none' }), request);
    expect(setState).toHaveBeenCalledWith('quota_exceeded');
  });

  it('refreshes the state when the AI consent turns out to be missing', async () => {
    const request = vi.fn().mockResolvedValue({ ok: false, error: 'ai_consent_required' });
    await click(analysis({ status: 'failed' }), request);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: query.queryKey });
  });

  it('sends a signed-out user to sign in and back to the workout', async () => {
    const request = vi.fn().mockResolvedValue({ ok: false, error: 'signed_out' });
    await click(analysis({ status: 'none' }), request);
    expect(assign).toHaveBeenCalledWith(`/sign-in?redirect=${encodeURIComponent(path)}`);
  });
});
