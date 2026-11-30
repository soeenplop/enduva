// Privacy-log replay entrypoint (`node dist/privacy-replay.js`, same image as the API; ADR-0003). Run it once after a
// restore of the Supabase database and/or Storage, in maintenance mode, BEFORE the API and the worker start: it
// applies the entire privacy event log (src/privacy-log/replay.ts). Safe to run again: it is idempotent, and a run
// that failed completes on the next one. Exit code 0 when everything was applied.
import { createDatabase } from '@enduva/db';
import { pino } from 'pino';

import { authUserDeleter } from './account-deletion/auth-admin.js';
import { appleConfig } from './apple/apple-config.js';
import { appleTokenRevoker } from './apple/revoke.js';
import { InvalidEnvError, loadReplayEnv, type ReplayEnv } from './config/env.js';
import { safeError } from './logging/safe-error.js';
import { postgresPrivacyLog } from './privacy-log/log.js';
import { replayPrivacyLog } from './privacy-log/replay.js';
import { deleteUserObjects, supabaseStorage } from './storage/storage.js';

function envOrExit(): ReplayEnv {
  try {
    return loadReplayEnv(process.env);
  } catch (error) {
    if (!(error instanceof InvalidEnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return process.exit(1);
  }
}

const env = envOrExit();
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'privacy-replay' } });
const api = createDatabase({ connectionString: env.API_DATABASE_URL, max: 2, applicationName: 'enduva-replay' });
const worker = createDatabase({ connectionString: env.WORKER_DATABASE_URL, max: 2, applicationName: 'enduva-replay' });
const log = postgresPrivacyLog(env.PRIVACY_LOG_DATABASE_URL);
const storage = supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);

let exitCode = 0;
try {
  // No user IDs in the output: counts only.
  const summary = await replayPrivacyLog(log, {
    api,
    purge: {
      db: worker,
      deleteAuthUser: authUserDeleter(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY),
      deleteObjects: (userId) => deleteUserObjects(storage, userId),
      revokeAppleToken: appleTokenRevoker(appleConfig(env)),
    },
    // The health-data purge (issue #212) plugs in here once it exists.
  });
  logger.info(summary, 'privacy event log replayed');
  if (summary.pending > 0)
    logger.warn({ pending: summary.pending }, 'deletions wait for restored running jobs; the worker completes them');
} catch (error) {
  logger.error({ err: safeError(error) }, 'privacy event log replay failed; run it again');
  exitCode = 1;
} finally {
  await Promise.allSettled([api.$client.end(), worker.$client.end(), log.close()]);
}
process.exit(exitCode);
