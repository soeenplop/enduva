// Throwaway databases next to the local one, for tests of the migrations themselves. They share the server's roles.
import pg from 'pg';

import { localUrl } from '../../scripts/local.mjs';

export interface ScratchDatabase {
  readonly url: string;
  query<T extends pg.QueryResultRow>(sql: string, values?: unknown[]): Promise<T[]>;
  drop(): Promise<void>;
}

/** The superuser's connection to a database named `name`, which must not exist yet after `drop()`. */
export async function scratchDatabase(name: string): Promise<ScratchDatabase> {
  const run = async (database: string, sql: string, values?: unknown[]) => {
    const client = new pg.Client({ connectionString: localUrl('postgres', database) });
    await client.connect();
    try {
      return await client.query(sql, values);
    } finally {
      await client.end();
    }
  };
  const drop = async () => {
    await run('postgres', `drop database if exists ${name} with (force)`);
  };
  await drop();
  return {
    url: localUrl('postgres', name),
    query: async <T extends pg.QueryResultRow>(sql: string, values?: unknown[]) =>
      (await run(name, sql, values)).rows as T[],
    drop,
  };
}
