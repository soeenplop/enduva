// Readiness and the privacy event log (ADR-0007 → Modes) against the LOCAL Supabase stack: in enabled mode the API is
// ready only while its log answers, is provisioned and is the one the database is bound to, so a failed provisioning
// or a replaced log shows in readiness, whatever the deployment around the API did.
import { randomUUID } from 'node:crypto';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, describe, expect, it } from 'vitest';

import { LOCAL_POOLER_URL, localAuth } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';
import { createTestApp, http, testEnv, UNREACHABLE_DATABASE_URL } from './support.js';

const auth = localAuth();
if (auth === undefined) console.warn('[skipped] local Supabase is not running: the readiness tests need `db:start`');

describe.skipIf(auth === undefined)('readiness with the privacy event log (e2e, local Supabase)', () => {
  const standIns: StandIn[] = [];
  afterAll(async () => {
    await Promise.allSettled(standIns.map((standIn) => standIn.drop()));
  });

  async function readiness(env: Record<string, string>) {
    const app: NestExpressApplication = await createTestApp(
      testEnv({ DATABASE_URL: LOCAL_POOLER_URL, AUTH_ISSUER: auth!.issuer, ...env }),
    );
    try {
      return (await http(app).get('/v1/health/ready')).body as Record<string, unknown>;
    } finally {
      await app.close();
    }
  }

  it('is ready with the bound log', async () => {
    const standIn = await privacyLogStandIn();
    standIns.push(standIn);
    expect(await readiness({ PRIVACY_LOG_DATABASE_URL: standIn.url })).toEqual({ status: 'ok', privacyLog: 'enabled' });
  });

  it('is not ready while the log is unreachable, unprovisioned or another log', async () => {
    const replaced = await privacyLogStandIn({ instanceId: randomUUID() });
    const empty = await privacyLogStandIn({ provisioned: false });
    standIns.push(replaced, empty);
    for (const url of [UNREACHABLE_DATABASE_URL, empty.url, replaced.url])
      expect(await readiness({ PRIVACY_LOG_DATABASE_URL: url })).toMatchObject({
        status: 503,
        code: 'privacy_log_unavailable',
      });
  });

  it('says so when the log is enabled but not configured (outside production) or disabled', async () => {
    expect(await readiness({})).toEqual({ status: 'ok', privacyLog: 'unconfigured' });
    expect(await readiness({ PRIVACY_LOG_ENABLED: 'false' })).toEqual({ status: 'ok', privacyLog: 'disabled' });
  });
});
