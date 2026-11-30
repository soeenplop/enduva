import { randomUUID } from 'node:crypto';

import pg from 'pg';

import { provisionPrivacyLog } from '../src/privacy-log/provision.js';

// The local stand-in for the `privacy-log` Postgres (ADR-0007): a database of its own on the LOCAL Supabase Postgres,
// outside the `postgres` database that a "restore" replaces, provisioned like production with an owner (`postgres`
// here) and its own runtime role. One fresh database and role per suite; both dropped afterwards.

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/**
 * The identity every local stand-in log gets: the suites and the local stacks share one local main database, which is
 * bound to one log identity (app.privacy_log_binding). A test of a replaced log provisions a random one instead.
 */
export const LOCAL_PRIVACY_LOG_INSTANCE = '00000000-0000-4000-8000-00000000e2e0';

export interface StandIn {
  /** As the runtime role: what the API, the worker and the replay get. */
  readonly url: string;
  /** As the owner. */
  readonly ownerUrl: string;
  readonly drop: () => Promise<void>;
}

/** A fresh database; provisioned unless `provisioned: false` (an empty database, as after a lost volume). */
export async function privacyLogStandIn({
  provisioned = true,
  instanceId = LOCAL_PRIVACY_LOG_INSTANCE,
}: { provisioned?: boolean; instanceId?: string } = {}): Promise<StandIn> {
  const suffix = randomUUID().replaceAll('-', '');
  const name = `enduva_privacy_log_${suffix}`;
  const role = `privacy_log_app_${suffix}`;
  const password = randomUUID();
  const ownerUrl = `postgresql://postgres:postgres@127.0.0.1:54322/${name}`;
  if (provisioned) {
    await provisionPrivacyLog({ ownerUrl, appRole: role, appPassword: password, instanceId });
    // The local main database is bound to the shared local identity (as the first provisioning run binds production).
    if (instanceId === LOCAL_PRIVACY_LOG_INSTANCE) await bindLocalDatabase();
  } else await admin(`create database ${name}`);
  return {
    url: provisioned ? `postgresql://${role}:${password}@127.0.0.1:54322/${name}` : ownerUrl,
    ownerUrl,
    async drop() {
      await admin(`drop database if exists ${name} with (force)`);
      await admin(`drop role if exists ${role}`);
    },
  };
}

async function admin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Local runtime password of the shared stand-in (also used by the web e2e suite). Not a secret. */
const SHARED_PASSWORD = 'enduva-local-privacy-log-app';

/** The shared, provisioned stand-in `enduva_privacy_log` with the runtime role `privacy_log_app`, as the runtime role. */
export async function sharedPrivacyLogUrl(): Promise<string> {
  await provisionPrivacyLog({
    ownerUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/enduva_privacy_log',
    appRole: 'privacy_log_app',
    appPassword: SHARED_PASSWORD,
    instanceId: LOCAL_PRIVACY_LOG_INSTANCE,
  });
  await bindLocalDatabase();
  return `postgresql://privacy_log_app:${SHARED_PASSWORD}@127.0.0.1:54322/enduva_privacy_log`;
}

/** Binds the local main database to the shared local log identity if it isn't bound yet. */
export async function bindLocalDatabase(): Promise<void> {
  await admin(
    `insert into app.privacy_log_binding (log_instance) values ('${LOCAL_PRIVACY_LOG_INSTANCE}') on conflict do nothing`,
  );
}
