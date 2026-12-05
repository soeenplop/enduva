import type { ActivityAnalysis } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_POLL_MS, analysisPollInterval, analysisView, requestFeedback } from '../src/activities/analysis';

const analysis = (fields: Partial<ActivityAnalysis> & Pick<ActivityAnalysis, 'status'>): ActivityAnalysis => fields;

describe('AI analysis state mapping', () => {
  it('hides the section until a readable state is known', () => {
    for (const outcome of [undefined, null, 'account_changed', 'not_found'] as const) {
      expect(analysisView(outcome)).toEqual({ kind: 'hidden' });
    }
  });

  it('maps each API status to its view', () => {
    expect(analysisView(analysis({ status: 'ready', text: 'Steady effort.' }))).toEqual({
      kind: 'ready',
      text: 'Steady effort.',
    });
    expect(analysisView(analysis({ status: 'ready' }))).toEqual({ kind: 'failed' });
    expect(analysisView(analysis({ status: 'pending' }))).toEqual({ kind: 'pending' });
    expect(analysisView(analysis({ status: 'none' }))).toEqual({ kind: 'none' });
    expect(analysisView(analysis({ status: 'failed' }))).toEqual({ kind: 'failed' });
    expect(analysisView(analysis({ status: 'unavailable', reason: 'not_configured' }))).toEqual({
      kind: 'not_configured',
    });
    expect(analysisView(analysis({ status: 'unavailable', reason: 'ai_consent_required' }))).toEqual({
      kind: 'ai_consent_required',
    });
    expect(analysisView('consent_required')).toEqual({ kind: 'health_consent_required' });
  });

  it('polls only while pending', () => {
    expect(analysisPollInterval(analysis({ status: 'pending' }))).toBe(ANALYSIS_POLL_MS);
    expect(analysisPollInterval(analysis({ status: 'ready', text: 'x' }))).toBe(false);
    expect(analysisPollInterval(analysis({ status: 'failed' }))).toBe(false);
    expect(analysisPollInterval('consent_required')).toBe(false);
    expect(analysisPollInterval(undefined)).toBe(false);
  });

  it('turns a refused request into a message', () => {
    expect(requestFeedback({ ok: true, analysis: analysis({ status: 'pending' }) })).toBeNull();
    expect(requestFeedback({ ok: false, error: 'quota_exceeded' })).toBe('quota_exceeded');
    expect(requestFeedback({ ok: false, error: 'unavailable' })).toBe('request_failed');
  });
});
