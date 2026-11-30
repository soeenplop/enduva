import { randomUUID } from 'node:crypto';

import pg from 'pg';

// The local stand-in for the `privacy-log` Postgres (ADR-0007): a database of its own on the LOCAL Supabase Postgres,
// outside the `postgres` database that a "restore" replaces. One fresh database per suite; dropped afterwards.

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

export interface StandIn {
  readonly url: string;
  readonly drop: () => Promise<void>;
}

export async function privacyLogStandIn(): Promise<StandIn> {
  const name = `enduva_privacy_log_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:54322/${name}`,
    async drop() {
      const client = new pg.Client({ connectionString: ADMIN_URL });
      await client.connect();
      try {
        await client.query(`drop database if exists ${name} with (force)`);
      } finally {
        await client.end();
      }
    },
  };
}

/** The shared stand-in `enduva_privacy_log` (also used by the web e2e suite), created if missing. */
export async function sharedPrivacyLogUrl(): Promise<string> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const { rowCount } = await admin.query(`select from pg_database where datname = 'enduva_privacy_log'`);
    if (rowCount === 0) await admin.query('create database enduva_privacy_log');
  } catch (error) {
    // Another suite created it meanwhile.
    if ((error as { code?: string }).code !== '42P04') throw error;
  } finally {
    await admin.end();
  }
  return 'postgresql://postgres:postgres@127.0.0.1:54322/enduva_privacy_log';
}
