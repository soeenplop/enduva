// The web server's error tracking (src/error-tracking/server.ts): the bundled server client sends a scrubbed event
// over its fetch transport. A local HTTP server stands in for GlitchTip.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { close, flush } from '@sentry/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { captureServerError, initServerErrorTracking } from '../src/error-tracking/server';

const bodies: string[] = [];
const glitchtip = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    bodies.push(Buffer.concat(chunks).toString());
    response.end('{}');
  });
});

beforeAll(async () => {
  glitchtip.listen(0, '127.0.0.1');
  await once(glitchtip, 'listening');
  const { port } = glitchtip.address() as AddressInfo;
  initServerErrorTracking(`http://public@127.0.0.1:${port}/7`);
});

afterAll(async () => {
  await close(2_000);
  glitchtip.close();
});

it('sends an SSR error to GlitchTip without health data, emails or IPs', async () => {
  const input = { weightKg: 81.4729, email: 'runner-7f3@example.com' };
  captureServerError(new Error(`profile "${JSON.stringify(input)}" failed for ${input.email}`));
  await flush(2_000);
  const sent = bodies.join('\n');
  expect(sent).toContain('"type":"Error"');
  expect(sent).toContain('"service":"web"');
  expect(sent).toContain('"user":{"ip_address":null}');
  for (const leak of ['81.4729', 'weightKg', 'runner-7f3']) expect(sent).not.toContain(leak);
});
