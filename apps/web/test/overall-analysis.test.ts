import type { OverallAnalysis, OverallAnalysisList } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import {
  formatDay,
  OVERALL_POLL_MS,
  overallListPollInterval,
  overallListView,
  overallRequestFeedback,
  overallVersionPollInterval,
  overallVersionView,
  selectedVersion,
} from '../src/ai/overall';

const version = (fields: Partial<OverallAnalysis> & Pick<OverallAnalysis, 'id' | 'status'>): OverallAnalysis => ({
  requestedAt: '2026-12-09T10:00:00Z',
  ...fields,
});
const output = {
  assessment: 'Steady base.',
  risks: [],
  focus: 'Sleep.',
  training: ['One easy run more.'],
  nutrition: [],
};
const list = (versions: OverallAnalysis[]): OverallAnalysisList => ({ availability: 'available', versions });

describe('overall analysis state mapping', () => {
  it('hides the page until the list is readable, and names a missing health consent', () => {
    for (const outcome of [undefined, null, 'account_changed'] as const) {
      expect(overallListView(outcome)).toEqual({ kind: 'hidden' });
    }
    expect(overallListView('consent_required')).toEqual({ kind: 'health_consent_required' });
    expect(overallListView({ availability: 'ai_consent_required', versions: [] })).toEqual({
      kind: 'list',
      availability: 'ai_consent_required',
      versions: [],
    });
  });

  it('selects the requested version if it is listed, else the newest', () => {
    const versions = [version({ id: 'b', status: 'ready' }), version({ id: 'a', status: 'ready' })];
    expect(selectedVersion(versions, 'a')?.id).toBe('a');
    expect(selectedVersion(versions, 'gone')?.id).toBe('b');
    expect(selectedVersion(versions, undefined)?.id).toBe('b');
    expect(selectedVersion([], undefined)).toBeUndefined();
  });

  it('maps a version to its view', () => {
    for (const outcome of [undefined, null, 'account_changed'] as const) {
      expect(overallVersionView(outcome)).toEqual({ kind: 'hidden' });
    }
    expect(overallVersionView('not_found')).toEqual({ kind: 'not_found' });
    expect(overallVersionView('consent_required')).toEqual({ kind: 'consent_required' });
    expect(overallVersionView(version({ id: 'a', status: 'pending' }))).toEqual({ kind: 'pending' });
    expect(overallVersionView(version({ id: 'a', status: 'failed' }))).toEqual({ kind: 'failed' });
    // Ready without an output can't be shown.
    expect(overallVersionView(version({ id: 'a', status: 'ready' }))).toEqual({ kind: 'failed' });
    const ready = version({ id: 'a', status: 'ready', output });
    expect(overallVersionView(ready)).toEqual({ kind: 'ready', output, analysis: ready });
  });

  it('polls only while a version is being written', () => {
    expect(overallListPollInterval(list([version({ id: 'a', status: 'pending' })]))).toBe(OVERALL_POLL_MS);
    expect(overallListPollInterval(list([version({ id: 'a', status: 'ready' })]))).toBe(false);
    expect(overallListPollInterval('consent_required')).toBe(false);
    expect(overallListPollInterval(undefined)).toBe(false);
    expect(overallVersionPollInterval(version({ id: 'a', status: 'pending' }))).toBe(OVERALL_POLL_MS);
    expect(overallVersionPollInterval(version({ id: 'a', status: 'failed' }))).toBe(false);
    expect(overallVersionPollInterval('not_found')).toBe(false);
  });

  it('turns a refused request into a message', () => {
    expect(overallRequestFeedback({ ok: true, analysis: version({ id: 'a', status: 'pending' }) })).toBeNull();
    expect(overallRequestFeedback({ ok: false, error: 'quota_exceeded' })).toBe('quota_exceeded');
    expect(overallRequestFeedback({ ok: false, error: 'unavailable' })).toBe('request_failed');
  });

  it('formats a local day without shifting it', () => {
    expect(formatDay('2026-12-09', 'en-GB')).toBe('9 Dec 2026');
    expect(formatDay('2026-12-09', 'de-DE')).toBe('09.12.2026');
  });
});
