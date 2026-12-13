// The AI foundation without a database (task 1.8): model registry, features, prompt versioning, and the runner's
// structured-output retry against recorded fixtures. The egress gate is stubbed here; ai-egress.e2e.test.ts runs it
// against the local Supabase stack.
import { consentPurposes } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AI_FEATURES } from '../src/ai/features.js';
import { AI_MODEL_ROLES, openAiModels } from '../src/ai/models.js';
import { definePrompt, promptRef } from '../src/ai/prompts/prompt.js';
import { AiOutputInvalid, runPrompt } from '../src/ai/run.js';
import { loadEnv, loadWorkerEnv } from '../src/config/env.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { testSummaryPrompt } from './ai-test-prompt.js';

const gate = vi.hoisted(() => ({ allowed: true, checks: 0 }));
vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) => {
    gate.checks++;
    return gate.allowed ? fn({ execute: async () => ({ rows: [] }) }) : undefined;
  },
}));

const db = {} as Database;
const call = { userId: '00000000-0000-4000-8000-000000000001', input: { distanceKm: 10 }, locale: 'en' } as const;
const aiEnv = {
  OPENAI_API_KEY: 'sk-test',
  AI_MODEL_FAST: 'm-fast',
  AI_MODEL_SMART: 'm-smart',
  AI_MODEL_VISION: 'm-vision',
};

beforeEach(() => {
  gate.allowed = true;
  gate.checks = 0;
});

describe('model registry', () => {
  it('resolves each role to the OpenAI model the environment names, and nothing without the full config', () => {
    const models = openAiModels(aiEnv);
    expect(AI_MODEL_ROLES.map((role) => models?.[role])).toMatchObject([
      { provider: expect.stringMatching(/^openai/), modelId: 'm-fast' },
      { modelId: 'm-smart' },
      { modelId: 'm-vision' },
    ]);
    expect(openAiModels({ ...aiEnv, AI_MODEL_VISION: undefined })).toBeUndefined();
    expect(openAiModels({})).toBeUndefined();
  });

  it('takes the AI variables together, in the API and the worker, without echoing the key', () => {
    const api = { AUTH_ISSUER: 'http://127.0.0.1:54321/auth/v1' };
    const apiUrl = 'postgresql://enduva_api_login:pw@127.0.0.1:54329/postgres';
    const workerUrl = 'postgresql://enduva_worker_login:pw@127.0.0.1:54329/postgres';
    expect(() => loadEnv({ ...api, DATABASE_URL: apiUrl, OPENAI_API_KEY: 'sk-s3cret' })).toThrow(
      'OPENAI_API_KEY: must be set together: OPENAI_API_KEY, AI_MODEL_FAST, AI_MODEL_SMART, AI_MODEL_VISION',
    );
    expect(() => loadEnv({ ...api, DATABASE_URL: apiUrl, OPENAI_API_KEY: 'sk-s3cret' })).not.toThrow(/s3cret/);
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, AI_MODEL_FAST: 'm' })).toThrow(/must be set together/);
    expect(loadWorkerEnv({ DATABASE_URL: workerUrl, ...aiEnv })).toMatchObject(aiEnv);
  });
});

describe('features and prompts', () => {
  it('ties every feature to an AI consent, never to health_data alone', () => {
    for (const { purpose } of Object.values(AI_FEATURES)) {
      expect(consentPurposes).toContain(purpose);
      expect(purpose).not.toBe('health_data');
    }
  });

  it('identifies prompts by id and version', () => {
    expect(promptRef(testSummaryPrompt)).toBe('test-summary@1');
    const base = { ...testSummaryPrompt };
    expect(() => definePrompt({ ...base, id: 'Test Summary' })).toThrow('Bad prompt id');
    expect(() => definePrompt({ ...base, version: 0 })).toThrow('Bad version');
    expect(() => definePrompt({ ...base, version: 1.5 })).toThrow('Bad version');
  });
});

describe('runPrompt', () => {
  it('sends the rendered prompt once and returns the validated output with prompt, model and usage', async () => {
    const model = replay(loadRecording('test-summary', testSummaryPrompt));
    const outcome = await runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, call);
    expect(outcome).toEqual({
      status: 'done',
      output: { summary: 'An easy 10 km run.' },
      prompt: 'test-summary@1',
      modelId: 'fixture-model',
      usage: { inputTokens: 21, outputTokens: 9 },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    // Stateless at the provider: OpenAI keeps neither request nor response.
    expect(model.doGenerateCalls[0]?.providerOptions).toEqual({ openai: { store: false } });
  });

  it('makes no transport retries on top of the structured-output retry', async () => {
    let sends = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        sends++;
        throw new APICallError({ message: 'overloaded', url: '', requestBodyValues: {}, statusCode: 503 });
      },
    });
    await expect(runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, call)).rejects.toThrow(
      'overloaded',
    );
    expect(sends).toBe(1);
  });

  it('retries invalid output once, counting both attempts', async () => {
    const model = replay(loadRecording('test-summary-invalid-once', testSummaryPrompt));
    const outcome = await runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, call);
    expect(outcome).toMatchObject({ status: 'done', usage: { inputTokens: 42, outputTokens: 13 } });
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('records one usage row per send, and sends a retry only if beforeRetry allows it', async () => {
    // A transaction that counts its statements: the timeout setting, then one usage row per send.
    const run = async (recording: string, beforeRetry?: () => Promise<boolean>) => {
      let statements = 0;
      const tx = { execute: async () => (statements++, { rows: [] }) };
      const model = replay(loadRecording(recording, testSummaryPrompt));
      const outcome = runPrompt(
        { db, models: fixtureModels(model), egress: async (_u, _f, fn) => fn(tx as never), beforeRetry },
        testSummaryPrompt,
        call,
      );
      return { outcome, rows: () => statements - 1, sends: () => model.doGenerateCalls.length };
    };
    const once = await run('test-summary-invalid-once');
    await once.outcome;
    expect([once.sends(), once.rows()]).toEqual([2, 2]);

    // No room: the run ends as invalid output without the retry.
    const skipped = await run('test-summary-invalid-once', async () => false);
    await expect(skipped.outcome).rejects.toBeInstanceOf(AiOutputInvalid);
    expect([skipped.sends(), skipped.rows()]).toEqual([1, 1]);

    const refused = await run('test-summary-invalid-once', async () => {
      throw new Error('quota used up');
    });
    await expect(refused.outcome).rejects.toThrow('quota used up');
    expect([refused.sends(), refused.rows()]).toEqual([1, 1]);
  });

  it('gives up after a second invalid output', async () => {
    const model = replay(loadRecording('test-summary-invalid', testSummaryPrompt));
    await expect(runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, call)).rejects.toBeInstanceOf(
      AiOutputInvalid,
    );
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('sends nothing when the gate refuses or AI is not configured', async () => {
    const model = replay(loadRecording('test-summary', testSummaryPrompt));
    gate.allowed = false;
    expect(await runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, call)).toEqual({
      status: 'refused',
    });
    expect(await runPrompt({ db, models: undefined }, testSummaryPrompt, call)).toEqual({ status: 'unavailable' });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('refuses a recording of another prompt version', () => {
    expect(() => loadRecording('test-summary', { ...testSummaryPrompt, version: 2 })).toThrow(
      'Recording test-summary is of test-summary@1, not test-summary@2',
    );
  });

  it('fails a request that differs from the recording', async () => {
    const model = replay(loadRecording('test-summary', testSummaryPrompt));
    await expect(
      runPrompt({ db, models: fixtureModels(model) }, testSummaryPrompt, { ...call, locale: 'de' }),
    ).rejects.toThrow();
  });
});
