// The disabled mode of the privacy event log (ADR-0007 → Modes) against the LOCAL Supabase stack:
// `PRIVACY_LOG_ENABLED=false` makes no connection to the log, lets deletions and consent changes proceed without
// logging, skips the binding check and reports the log as disabled in readiness.
import { consentVersions } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv, UNREACHABLE_DATABASE_URL } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: the disabled-mode tests need `db:start`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('privacy event log disabled (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        PRIVACY_LOG_ENABLED: 'false',
        // Ignored when disabled: nothing listens there, and no request may try to reach it.
        PRIVACY_LOG_DATABASE_URL: UNREACHABLE_DATABASE_URL,
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 1 });
  });

  afterAll(async () => {
    await app?.close();
    if (users.length > 0)
      await admin.execute(
        sql`delete from app.account_deletions where user_id in (${sql.join(
          users.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await admin?.$client.end();
  });

  async function user(): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    return session;
  }

  const bearer = (session: Session) => `Bearer ${session.accessToken}`;

  it('changes consents without logging them', async () => {
    const session = await user();
    const granted = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(session))
      .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' });
    expect(granted.status).toBe(200);
    const withdrawn = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(session))
      .send({ granted: false, source: 'web' });
    expect(withdrawn.body).toMatchObject({ granted: false });
  });

  it('deletes accounts without logging them', async () => {
    const session = await user();
    const res = await http(app).delete('/v1/me').set('authorization', bearer(session)).send({ confirmation: 'DELETE' });
    expect(res.status).toBe(202);
    const { rows } = await admin.execute(sql`select from app.account_deletions where user_id = ${session.userId}`);
    expect(rows).toHaveLength(1);
  });

  it('reports the log as disabled in readiness', async () => {
    const res = await http(app).get('/v1/health/ready');
    expect(res.body).toEqual({ status: 'ok', privacyLog: 'disabled' });
  });
});
