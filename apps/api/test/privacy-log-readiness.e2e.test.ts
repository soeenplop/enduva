// Readiness and the privacy event log (ADR-0007, ADR-0010 → Privacy log) against the local stack: the API is ready
// only while its database answers and the API role may write privacy events, so a database whose log isn't migrated
// shows in readiness.
import { createDatabase } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ADMIN_URL, API_URL, localAuth } from './local-supabase.js';
import { createTestApp, http, testEnv, UNREACHABLE_DATABASE_URL } from './support.js';

const auth = localAuth();
if (auth === undefined) console.warn('[skipped] local stack is not running: the readiness tests need `db:start`');

describe.skipIf(auth === undefined)('readiness with the privacy event log (e2e, local stack)', () => {
  async function readiness(databaseUrl = API_URL) {
    const app: NestExpressApplication = await createTestApp(
      testEnv({ DATABASE_URL: databaseUrl, AUTH_ISSUER: auth!.issuer }),
    );
    try {
      return (await http(app).get('/v1/health/ready')).body as Record<string, unknown>;
    } finally {
      await app.close();
    }
  }

  it('is ready with the migrated log', async () => {
    expect(await readiness()).toEqual({ status: 'ok', privacyLog: 'enabled' });
  });

  it('is not ready while the API role may not write privacy events', async () => {
    const admin = createDatabase({ connectionString: ADMIN_URL, max: 1 });
    try {
      await admin.execute(sql`revoke insert on privacy_log.events from enduva_api`);
      expect(await readiness()).toMatchObject({ status: 503, code: 'privacy_log_unavailable' });
    } finally {
      await admin.execute(sql`grant insert (id, type, user_id, payload) on privacy_log.events to enduva_api`);
      await admin.$client.end();
    }
  });

  it('is not ready while the database is unreachable', async () => {
    expect(await readiness(UNREACHABLE_DATABASE_URL)).toMatchObject({ status: 503, code: 'database_unavailable' });
  });
});
