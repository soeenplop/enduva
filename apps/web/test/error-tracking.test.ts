// The web server's error tracking through the real server entry: the built server (`pnpm build` first, as for
// ssr.test.ts) renders /sign-in, whose server function fails because the Turnstile site key is missing. The
// `serverErrors` middleware reports it; a local HTTP server stands in for GlitchTip and receives the envelope.
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';

const bodies: string[] = [];
const paths: string[] = [];
const glitchtip = createServer((request, response) => {
  paths.push(request.url ?? '');
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    bodies.push(Buffer.concat(chunks).toString());
    response.end('{}');
  });
});
let child: ChildProcess;
let web: string;
let dsn: string;

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

beforeAll(async () => {
  const glitchtipPort = await listen(glitchtip);
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  web = `http://127.0.0.1:${port}`;
  dsn = `http://public@127.0.0.1:${glitchtipPort}/7`;
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      PATH: process.env['PATH'] ?? '',
      HOST: '127.0.0.1',
      PORT: String(port),
      ENDUVA_WEB_ORIGIN: web,
      // Nothing listens on port 1; no Turnstile site key, so the sign-in options fail.
      ENDUVA_API_URL: 'http://127.0.0.1:1',
      ENDUVA_AUTH_URL: 'http://127.0.0.1:1',
      ENDUVA_AUTH_PUBLISHABLE_KEY: 'test-publishable-key',
      ENDUVA_GLITCHTIP_DSN: dsn,
    },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (
      (await fetch(`${web}/healthz`).then(
        (res) => res.status,
        () => 0,
      )) === 200
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server.mjs did not start within 15 s');
  // Above the 15 s start-up polling, so a slow start fails with the message above.
}, 20_000);

afterAll(() => {
  child.kill();
  glitchtip.close();
});

it('reports a failing server function from a real request, scrubbed', async () => {
  await fetch(`${web}/sign-in?email=runner-7f3%40example.com&weightKg=81.4729`);
  for (let attempt = 0; attempt < 40 && !bodies.some((body) => body.includes('"exception"')); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const sent = bodies.join('\n');
  expect(sent).toContain('"type":"Error"');
  expect(sent).toContain('"value":"[Filtered]"');
  expect(sent).toContain('"service":"web"');
  expect(sent).toContain('"user":{"ip_address":null}');
  for (const leak of ['TURNSTILE', 'runner-7f3', '81.4729']) expect(sent).not.toContain(leak);
  // Above the 10 s envelope polling, so a slow envelope fails with the assertions above.
}, 15_000);

it("forwards the browser SDK's envelopes from the same-origin tunnel to GlitchTip", async () => {
  const envelope = `${JSON.stringify({ dsn })}\n{"type":"event"}\n{"message":"tunnel-probe"}`;
  const res = await fetch(`${web}/relay`, { method: 'POST', body: envelope });
  expect(res.status).toBe(200);
  expect(bodies).toContain(envelope);
  expect(paths).toContain('/api/7/envelope/?sentry_key=public');
  expect((await fetch(`${web}/relay`)).status).toBe(405);
});

it('answers 413 to an oversized chunked upload to the tunnel', async () => {
  // Chunked, no Content-Length: the server stops reading at the cap, and the 413 must still reach the client.
  const status = await new Promise<number>((resolve, reject) => {
    const req = httpRequest(`${web}/relay`, { method: 'POST', signal: AbortSignal.timeout(3000) }, (res) => {
      resolve(res.statusCode ?? 0);
      req.destroy();
    });
    req.on('error', reject);
    req.write(`${JSON.stringify({ dsn })}\n{"type":"event"}\n`);
    const chunk = ' '.repeat(64 * 1024);
    let sent = 0;
    const pump = () => {
      while (!req.destroyed && sent < 2 * 1024 * 1024) {
        sent += chunk.length;
        if (!req.write(chunk)) return void req.once('drain', pump);
      }
      // Leave the request body unfinished until the server responds.
    };
    pump();
  });
  expect(status).toBe(413);
  expect(bodies.some((body) => body.length > 1024 * 1024)).toBe(false);
});
