import { randomUUID } from 'node:crypto';

import pg from 'pg';

import { provisionPrivacyLog } from '../src/privacy-log/provision.js';

// The local stand-in for the `privacy-log` Postgres (ADR-0007): a database of its own on the LOCAL Supabase Postgres,
// outside the `postgres` database that a "restore" replaces, provisioned like production with an owner (`postgres`
// here) and its own runtime role. One fresh database and role per suite; both dropped afterwards.

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

export interface StandIn {
  /** As the runtime role: what the API, the worker and the replay get. */
  readonly url: string;
  /** As the owner. */
  readonly ownerUrl: string;
  readonly drop: () => Promise<void>;
}

/** A fresh database; provisioned unless `provisioned: false` (an empty database, as after a lost volume). */
export async function privacyLogStandIn({ provisioned = true } = {}): Promise<StandIn> {
  const suffix = randomUUID().replaceAll('-', '');
  const name = `enduva_privacy_log_${suffix}`;
  const role = `privacy_log_app_${suffix}`;
  const password = randomUUID();
  const ownerUrl = `postgresql://postgres:postgres@127.0.0.1:54322/${name}`;
  if (provisioned) await provisionPrivacyLog({ ownerUrl, appRole: role, appPassword: password });
  else await admin(`create database ${name}`);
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
