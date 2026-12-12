// Privacy-log replay entrypoint (`node dist/privacy-replay.js`, same image as the API; ADR-0007). Run it once after a
// restore of the Supabase database and/or Storage, in maintenance mode, BEFORE the API and the worker start: it
// applies the entire privacy event log (src/privacy-log/replay.ts). Safe to run again: it is idempotent, and a run
// that failed completes on the next one. Exit code 0: everything applied; 1: failed, run it again; 2: deletions still
// pending, stay in maintenance mode and run it again (README → Privacy-log replay).
import { createDatabase } from '@enduva/db';
import { pino } from 'pino';

import { authUserDeleter } from './account-deletion/auth-admin.js';
import { appleConfig } from './apple/apple-config.js';
import { appleTokenRevoker } from './apple/revoke.js';
import { InvalidEnvError, loadReplayEnv, parsePrivacyLogEnabled, type ReplayEnv } from './config/env.js';
import { safeError } from './logging/safe-error.js';
import { PrivacyLogMismatchError, PrivacyLogUnboundError } from './privacy-log/binding.js';
import { PrivacyLogUnprovisionedError, postgresPrivacyLog } from './privacy-log/log.js';
import { replayExitCode, replayPrivacyLog } from './privacy-log/replay.js';
import { replayHealthDataPurge } from './consent/health-purge.js';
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

// Disabled mode (ADR-0007 → Modes): there is no log, so there is nothing to replay, and a restore can bring deleted
// accounts and withdrawn consents back. Refuse rather than report success.
let enabled: boolean;
try {
  // The same rule as the API and the worker: a typo fails here instead of counting as enabled.
  enabled = parsePrivacyLogEnabled(process.env['PRIVACY_LOG_ENABLED']);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
if (!enabled) {
  process.stderr.write(
    'privacy-log replay refused: PRIVACY_LOG_ENABLED=false, so no privacy event log exists to replay. Deletions and consent changes since the backup are not recoverable from it (ADR-0007 → Modes).\n',
  );
  process.exit(1);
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
    purgeHealthData: (userId, before) => replayHealthDataPurge({ db: worker, storage }, userId, before),
    // The restore procedure runs this with the API and the worker stopped.
    workersStopped: true,
    ...(env.PRIVACY_LOG_EXPECTED_INSTANCE === undefined ? {} : { expectedInstance: env.PRIVACY_LOG_EXPECTED_INSTANCE }),
  });
  exitCode = replayExitCode(summary);
  if (exitCode === 0) logger.info(summary, 'privacy event log replayed; the API and the worker may start');
  else
    logger.error(
      summary,
      'privacy event log replay incomplete: deletions are still pending. Stay in maintenance mode, make sure no worker runs, and run it again',
    );
} catch (error) {
  logger.error(
    { err: safeError(error) },
    error instanceof PrivacyLogUnprovisionedError
      ? 'privacy event log replay failed: the log database is not provisioned (wrong database or lost volume?)'
      : error instanceof PrivacyLogMismatchError
        ? 'privacy event log replay failed: this is not the log the database is bound to, or not the expected one (restore it from its backup, ADR-0007)'
        : error instanceof PrivacyLogUnboundError
          ? 'privacy event log replay failed: the restored database is not bound to a log; verify the log and name its identity in PRIVACY_LOG_EXPECTED_INSTANCE (ADR-0007)'
          : 'privacy event log replay failed; run it again',
  );
  exitCode = 1;
} finally {
  await Promise.allSettled([api.$client.end(), worker.$client.end(), log.close()]);
}
process.exit(exitCode);
