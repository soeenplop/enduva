import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

// The LOCAL Supabase stack only (`pnpm --filter @enduva/db db:start`), never a hosted project, plus the API built
// from this checkout. Users are synthetic. ENDUVA_SUPABASE_WORKDIR points at another local stack's directory.

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

export interface LocalStack {
  readonly authUrl: string;
  readonly publishableKey: string;
  readonly secretKey: string;
  readonly mailUrl: string;
  readonly poolerUrl: string;
  /** The local Postgres as `postgres`, for the privacy event log's stand-in database. */
  readonly dbUrl: string;
}

/** Cloudflare's documented test token, accepted by the test secret in supabase/config.toml. */
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/** The running stack's URLs and keys, or undefined if none runs. */
export function localStack(): LocalStack | undefined {
  try {
    const workdir = process.env['ENDUVA_SUPABASE_WORKDIR'] ?? repoRoot;
    const status = JSON.parse(
      execFileSync('supabase', ['status', '--output', 'json', '--workdir', workdir], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15_000,
      }),
    ) as Record<string, string | undefined>;
    const { API_URL, PUBLISHABLE_KEY, SECRET_KEY, MAILPIT_URL, DB_URL } = status;
    if (!API_URL || !PUBLISHABLE_KEY || !SECRET_KEY || !MAILPIT_URL || !DB_URL) return undefined;
    // The transaction pooler as the API login (supabase/seed.sql), next to the database port.
    const dbPort = Number(new URL(DB_URL).port);
    const poolerUrl = `postgresql://enduva_api_login.pooler-dev:enduva-local-api@127.0.0.1:${dbPort + 7}/postgres`;
    return {
      authUrl: API_URL,
      publishableKey: PUBLISHABLE_KEY,
      secretKey: SECRET_KEY,
      mailUrl: MAILPIT_URL,
      poolerUrl,
      dbUrl: DB_URL,
    };
  } catch {
    return undefined;
  }
}

/**
 * A TCP port on the loopback interface that is free right now, for servers that need their URL before they start.
 * Drawn at random from 20000-29999, below the OS ephemeral ranges (Linux 32768+, macOS 49152+), so the test's own
 * outgoing connections (fetch, the browser, the database) can never take it between this probe and the server's bind.
 * Another server may still bind it first; startApi and startPreviewOnFreePort retry with a new port then.
 */
export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    const server = createServer();
    const bound = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (bound) {
      await new Promise((resolve) => server.close(resolve));
      return port;
    }
  }
  throw new Error('No free port in 20000-29999');
}

/**
 * Runs `start` on a fresh free port. If the server exits before it is ready (as when another process took the port
 * meanwhile), retries twice on a new port; other failures, such as a timeout, throw at once.
 */
export async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start(await freePort());
    } catch (error) {
      if (attempt >= 3 || !/exited with code/.test(String(error))) throw error;
      console.warn(`Retrying on another port: ${String(error)}`);
    }
  }
}

/** Local runtime password of the shared privacy-log stand-in (apps/api test/privacy-log-standin.ts). Not a secret. */
const PRIVACY_LOG_PASSWORD = 'enduva-local-privacy-log-app';

/**
 * The privacy event log's local stand-in (ADR-0007): the database `enduva_privacy_log` on the local Postgres,
 * provisioned by the built API's provisioning command with the local owner, as in production. Returns the runtime
 * role's URL.
 */
function privacyLogUrl(stack: LocalStack): string {
  const owner = new URL(stack.dbUrl);
  owner.pathname = '/enduva_privacy_log';
  execFileSync('node', ['dist/privacy-log-provision.js'], {
    cwd: new URL('../../api/', import.meta.url),
    env: {
      ...process.env,
      PRIVACY_LOG_OWNER_URL: owner.toString(),
      PRIVACY_LOG_APP_PASSWORD: PRIVACY_LOG_PASSWORD,
      // The identity every local log shares (apps/api test/privacy-log-standin.ts, ADR-0007).
      PRIVACY_LOG_INSTANCE_ID: '00000000-0000-4000-8000-00000000e2e0',
      // Binds the local main database to that identity, so the API accepts privacy writes (ADR-0007).
      WORKER_DATABASE_URL: `postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:${owner.port}/postgres`,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 30_000,
  });
  const runtime = new URL(owner);
  runtime.username = 'privacy_log_app';
  runtime.password = PRIVACY_LOG_PASSWORD;
  return runtime.toString();
}

/** Starts the built API (apps/api/dist) against the local stack, with `env` on top, and waits until it is ready. */
export async function startApi(stack: LocalStack, env: Record<string, string> = {}) {
  const privacyLog = privacyLogUrl(stack);
  return onFreePort((port) => startApiOn(stack, privacyLog, port, env));
}

async function startApiOn(stack: LocalStack, privacyLog: string, port: number, env: Record<string, string>) {
  const child = spawn('node', ['dist/main.js'], {
    cwd: new URL('../../api/', import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      LOG_LEVEL: 'warn',
      DATABASE_URL: stack.poolerUrl,
      AUTH_ISSUER: `${stack.authUrl}/auth/v1`,
      SUPABASE_URL: stack.authUrl,
      SUPABASE_SECRET_KEY: stack.secretKey,
      PRIVACY_LOG_DATABASE_URL: privacyLog,
      // The tests sign in and save more often than a person would.
      THROTTLE_LIMIT: '10000',
      ...env,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const url = `http://127.0.0.1:${port}`;
  const stop = () => void child.kill();
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`API exited with code ${String(child.exitCode)}`);
    const ready = await fetch(`${url}/v1/health/ready`).then(
      (res) => res.ok,
      () => false,
    );
    if (ready) return { url, stop };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  stop();
  throw new Error('API not ready within 20 s');
}

/**
 * Starts the built worker (apps/api/dist/worker.js) against the local stack and waits until it has started pg-boss.
 * `stop` resolves once the process has exited, so no worker outlives its test file: the other files rely on requested
 * work (a data export, a training load) staying pending. `env` goes on top (an AI provider, say).
 */
export async function startWorker(stack: LocalStack, env: Record<string, string> = {}) {
  const dbPort = Number(new URL(stack.dbUrl).port);
  const privacyLog = privacyLogUrl(stack);
  const child = spawn('node', ['dist/worker.js'], {
    cwd: new URL('../../api/', import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: `postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:${dbPort}/postgres`,
      SUPABASE_URL: stack.authUrl,
      SUPABASE_SECRET_KEY: stack.secretKey,
      PRIVACY_LOG_DATABASE_URL: privacyLog,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  // SIGTERM lets the worker finish its job; if it hasn't exited after 10 s, SIGKILL it so it can't outlive the file.
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await exited;
    clearTimeout(timer);
  };
  await new Promise<void>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      void stop();
      reject(new Error(`Worker not ready within 20 s:\n${output}`));
    }, 20_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('smoke job enqueued')) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        // Keep draining stdout so the pipe buffer never stalls the worker.
        child.stdout.resume();
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Worker exited with code ${String(code)} before it was ready:\n${output}`));
    });
  });
  return { stop };
}

async function auth(stack: LocalStack, path: string, body: object, key = stack.publishableKey) {
  const res = await fetch(`${stack.authUrl}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Local Auth POST ${path}: ${res.status}`);
  return res.json() as Promise<Record<string, unknown>>;
}

/** A confirmed synthetic user, signed in: the session as the web server would store it. */
export async function newSession(stack: LocalStack) {
  const email = `e2e-${randomUUID()}@example.com`;
  const password = randomUUID();
  await auth(stack, 'admin/users', { email, password, email_confirm: true }, stack.secretKey);
  const body = await auth(stack, 'token?grant_type=password', {
    email,
    password,
    gotrue_meta_security: { captcha_token: TURNSTILE_TEST_TOKEN },
  });
  return {
    email,
    password,
    accessToken: String(body['access_token']),
    refreshToken: String(body['refresh_token']),
    expiresAt: Number(body['expires_at']),
  };
}

/** The link in the mail to `to` (Mailpit's API), polling until it arrives. The mail is deleted after reading. */
export async function mailedLink(stack: LocalStack, to: string): Promise<URL> {
  const search = `${stack.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`;
  for (let attempt = 0; attempt < 50; attempt++) {
    const { messages } = (await (await fetch(search)).json()) as { messages: { ID: string }[] };
    const id = messages[0]?.ID;
    if (id !== undefined) {
      const { HTML } = (await (await fetch(`${stack.mailUrl}/api/v1/message/${id}`)).json()) as { HTML: string };
      await fetch(search, { method: 'DELETE' });
      const href = /href="([^"]+)"/.exec(HTML)?.[1];
      if (href !== undefined) return new URL(href.replaceAll('&amp;', '&'));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No mail to ${to}`);
}
