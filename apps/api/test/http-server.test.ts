// The API's HTTP server settings (configureApp): a request may stay open long enough for an AI routine generation,
// whose two model calls of up to 60 s each the web server waits 150 s for (#414).
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { HTTP_REQUEST_TIMEOUT_MS } from '../src/app.module.js';
import { createTestApp, testEnv } from './support.js';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await createTestApp(testEnv());
});

afterAll(async () => {
  await app.close();
});

it('lets a request run longer than the web server waits for a routine generation', () => {
  expect(HTTP_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(180_000);
  expect(app.getHttpServer().requestTimeout).toBe(HTTP_REQUEST_TIMEOUT_MS);
});
