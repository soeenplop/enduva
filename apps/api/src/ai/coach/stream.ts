import type { CoachReply } from '@enduva/contracts';
import type { Response } from 'express';
import { ProblemException } from '../../problem/problem.js';

type Progress = { kind: 'tool' | 'reset' } | { kind: 'text'; delta: string };
export type Report = (event: Progress) => void;

/** AI SDK UI message stream. Only the committed result carries cards and message IDs. */
export async function streamTurn(
  response: Response,
  run: (report: Report, signal: AbortSignal) => Promise<CoachReply>,
) {
  const controller = new AbortController();
  const close = () => controller.abort();
  response.on('close', close);
  response.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
    'x-vercel-ai-ui-message-stream': 'v1',
  });
  response.flushHeaders();
  const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 10000);
  const emit = (data: unknown) => {
    if (!response.destroyed)
      response.write(`data: ${JSON.stringify({ type: 'data-coach', transient: true, data })}\n\n`);
  };
  try {
    const reply = await run(emit, controller.signal);
    emit({ kind: 'committed', reply });
  } catch (error) {
    emit({ kind: 'failed', code: error instanceof ProblemException ? error.code : 'internal_error' });
  } finally {
    clearInterval(heartbeat);
    response.off('close', close);
    if (!response.destroyed) response.end('data: [DONE]\n\n');
  }
}
