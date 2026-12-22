import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import type { CoachReply } from '@enduva/contracts';
import { expect, it, vi } from 'vitest';
import { ProblemException } from '../src/problem/problem.js';
import { streamTurn } from '../src/ai/coach/stream.js';

function output() {
  const chunks: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    status: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    flushHeaders: vi.fn(),
    write: (chunk: string) => chunks.push(chunk),
    end: (chunk: string) => chunks.push(chunk),
  });
  return { flush: response.flushHeaders, response: response as unknown as Response, body: () => chunks.join('') };
}

it('streams drafts and heartbeats before commit, then sends one authoritative reply', async () => {
  vi.useFakeTimers();
  try {
    const { response, body } = output();
    const pending = Promise.withResolvers<CoachReply>();
    const turn = streamTurn(response, async (report) => {
      report({ kind: 'ready' });
      report({ kind: 'tool' });
      report({ kind: 'text', delta: 'Hello\nworld' });
      return pending.promise;
    });
    vi.advanceTimersByTime(10000);
    expect(body()).toContain(': heartbeat');
    expect(body()).toContain('Hello\\nworld');
    expect(body()).not.toContain('committed');
    pending.resolve({ reply: { cards: [] } } as unknown as CoachReply);
    await turn;
    expect(body()).toContain('committed');
    expect(body()).toContain('[DONE]');
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('does not expose errors or confirm rolled-back changes', async () => {
  const { response, body } = output();
  await streamTurn(response, async (report) => {
    report({ kind: 'ready' });
    throw new Error('private data');
  });
  expect(body()).toContain('failed');
  expect(body()).not.toMatch(/private data|committed/);
});

it('propagates disconnection to the turn', async () => {
  const { response } = output();
  let aborted = false;
  await streamTurn(response, async (report, signal) => {
    report({ kind: 'ready' });
    response.emit('close');
    aborted = signal.aborted;
    throw new Error('aborted');
  });
  expect(aborted).toBe(true);
  expect(response.listenerCount('close')).toBe(0);
});

it.each(['unauthorized', 'device_revoked'] as const)('leaves %s to the HTTP 401 handler', async (code) => {
  const { response, body, flush } = output();
  const denial = new ProblemException(code);
  await expect(
    streamTurn(response, async () => {
      throw denial;
    }),
  ).rejects.toBe(denial);
  expect(flush).not.toHaveBeenCalled();
  expect(body()).toBe('');
});
