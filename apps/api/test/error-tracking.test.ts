import { Body, Controller, Post, Query } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as Sentry from '@sentry/node';
import { DrizzleQueryError } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { Public } from '../src/auth/auth.guard.js';
import { captureError, initErrorTracking } from '../src/error-tracking.js';
import { createTestApp, http, testEnv } from './support.js';

const envelopes: string[] = [];
const userId = '6f1c2b8e-5a4d-4c3b-9e2f-1a2b3c4d5e6f';

@Public()
@Controller('boom')
class BoomController {
  /** Echoes request data into the error, as careless code would. The values never appear in this source. */
  @Post()
  fail(@Query('email') email: string, @Body() body: { weightKg: number; token: string }): never {
    throw Object.assign(new Error(`weight "${body.weightKg}" rejected for ${email}?token=${body.token}`), { body });
  }

  /** A failed profile update as Drizzle reports it: the bound values unquoted in the message, a cause below it. */
  @Post('drizzle')
  drizzle(@Body() body: { weightKg: number; heartRateBpm: number }): never {
    Sentry.addBreadcrumb({ category: 'http', message: `request body: ${body.heartRateBpm}` });
    const cause = new Error(`value ${body.weightKg} out of range`);
    throw new DrizzleQueryError('update "profiles" set "weight_kg" = $1', [body.weightKg], cause);
  }
}

let app: NestExpressApplication;

beforeAll(async () => {
  initErrorTracking({
    dsn: 'https://public@errors.example.invalid/1',
    service: 'api',
    environment: 'test',
    transport: (options) =>
      Sentry.createTransport(options, ({ body }) => {
        envelopes.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return Promise.resolve({ statusCode: 200 });
      }),
  });
  app = await createTestApp(testEnv(), { controllers: [BoomController] });
});

afterAll(async () => {
  await app.close();
  await Sentry.close();
});

it('sends an unexpected API error scrubbed, with the route pattern and no health data or secrets', async () => {
  const res = await http(app)
    .post(`/v1/boom?email=${encodeURIComponent('runner-7f3@example.com')}`)
    .set('cookie', 'sb=s3cr3t-cookie')
    .send({ weightKg: 81.4729, heartRateBpm: 173.0291, token: 's3cr3t-token' });
  expect(res.status).toBe(500);
  await Sentry.flush(2_000);
  const sent = envelopes.join('\n');
  expect(sent).toContain('"type":"Error"');
  expect(sent).toContain('"route":"/v1/boom"');
  // Distinctive values, so a match can't come from memory sizes or addresses in the event's runtime contexts.
  for (const leak of ['81.4729', '173.0291', 'runner-7f3', 's3cr3t']) expect(sent).not.toContain(leak);
});

it('sends a Drizzle query error with its cause and a breadcrumb without the bound values', async () => {
  envelopes.length = 0;
  const res = await http(app).post('/v1/boom/drizzle').send({ weightKg: 92.6183, heartRateBpm: 164.3807 });
  expect(res.status).toBe(500);
  await Sentry.flush(2_000);
  const sent = envelopes.join('\n');
  // The cause is sent as a linked exception, scrubbed like the error itself.
  expect(sent).toContain('"source":"cause"');
  expect(sent).toContain(`"request_id":"${String(res.headers['x-request-id'])}"`);
  expect(sent).toContain('"category":"http"');
  // The values; the frames' source lines (code, not data) may still name the fields.
  for (const leak of ['92.6183', '164.3807']) expect(sent).not.toContain(leak);
  const event = envelopes
    .flatMap((envelope) => envelope.split('\n'))
    .map((line) => JSON.parse(line) as { exception?: { values: { value?: string }[] } })
    .find((item) => item.exception !== undefined);
  expect(event?.exception?.values.map(({ value }) => value)).toEqual(['[Filtered]', '[Filtered]']);
});

it('sends only the pseudonymous user ID, without an IP', async () => {
  envelopes.length = 0;
  captureError(new Error('x'), { userId });
  await Sentry.flush(2_000);
  expect(envelopes.join('\n')).toContain(`"user":{"id":"${userId}","ip_address":null}`);
});
