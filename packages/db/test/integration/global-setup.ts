import pg from 'pg';

import { localUrl } from '../../scripts/local.mjs';

/** Fails early, with the command to run, when the local database is not there. */
export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: localUrl() });
  try {
    await client.connect();
    await client.query('select from app.profiles limit 1');
  } catch (error) {
    throw new Error('The local database is not running. Start it with `pnpm db:postgres` and `pnpm db:reset`.', {
      cause: error,
    });
  } finally {
    await client.end();
  }
}
