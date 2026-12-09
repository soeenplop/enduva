import type { ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitForApi(child: ChildProcess, url: string, token: string): Promise<void> {
  const startup = new AbortController();
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    startup.abort(new Error(`API exited with code ${String(code)} (signal: ${String(signal)}) before it was ready`));
  };
  const onError = (error: Error) => startup.abort(error);
  child.once('exit', onExit);
  child.once('error', onError);
  const timeout = setTimeout(() => startup.abort(new Error('API not ready within 20 s')), 20_000);
  const { signal } = startup;

  try {
    if (child.exitCode !== null || child.signalCode !== null) onExit(child.exitCode, child.signalCode);
    signal.throwIfAborted();

    while (true) {
      const response = await fetch(`${url}/v1/health/ready`, {
        redirect: 'manual',
        signal,
      }).catch(() => undefined);
      const ready = response?.ok && response.headers.get('X-Enduva-E2E-Readiness') === token;
      await response?.body?.cancel();
      signal.throwIfAborted();
      if (ready) return;
      await delay(200, undefined, { signal });
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timeout);
    child.off('exit', onExit);
    child.off('error', onError);
  }
}
