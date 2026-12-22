import type { CoachReply } from '@enduva/contracts';
import type { Response } from 'express';
import { ProblemException } from '../../problem/problem.js';

type Progress = { kind: 'ready' | 'tool' | 'reset' } | { kind: 'text'; delta: string };
export type Report = (event: Progress) => void;

/** AI SDK UI message stream. Only the committed result carries cards and message IDs. */
export async function streamTurn(
  response: Response,
  run: (report: Report, signal: AbortSignal) => Promise<CoachReply>,
) {
  const controller = new AbortController();
  const close = () => controller.abort();
  response.on('close', close);
  if (response.destroyed) close();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  // Leave headers untouched through both account checks so the normal HTTP error filter handles denials.
  function begin() {
    controller.signal.throwIfAborted();
    response.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'x-vercel-ai-ui-message-stream': 'v1',
    });
    response.flushHeaders();
    heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 10000);
  }
  const emit = (data: unknown) => {
    if (!response.destroyed)
      response.write(`data: ${JSON.stringify({ type: 'data-coach', transient: true, data })}\n\n`);
  };
  try {
    const reply = await run((event) => (event.kind === 'ready' ? begin() : emit(event)), controller.signal);
    emit({ kind: 'committed', reply });
  } catch (error) {
    if (!heartbeat) throw error;
    emit({ kind: 'failed', code: error instanceof ProblemException ? error.code : 'internal_error' });
  } finally {
    clearInterval(heartbeat);
    response.off('close', close);
    if (heartbeat && !response.destroyed) response.end('data: [DONE]\n\n');
  }
}
