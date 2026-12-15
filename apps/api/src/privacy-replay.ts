// Privacy-log replay entrypoint (`node dist/privacy-replay.js`, same image as the API; ADR-0007, ADR-0010). Run it once
// after a restore of the database and/or Storage, in maintenance mode, BEFORE the API and the worker start. It first
// reconciles deletions and revoked sessions from Supabase Auth (src/account-deletion/auth-reconcile.ts), which a restore
// doesn't touch, then applies the entire privacy event log (src/privacy-log/replay.ts). Safe to run again: it is
// idempotent, and a run that failed completes on the next one. Exit code 0: everything applied; 1: failed, run it again;
// 2: deletions still pending, stay in maintenance mode and run it again (README → Privacy-log replay).
import { createDatabase } from '@enduva/db';
import { pino } from 'pino';

import { authUserDeleter, supabaseAuth } from './account-deletion/auth-admin.js';
import { MassDeletionError, reconcileFromAuth } from './account-deletion/auth-reconcile.js';
import { appleConfig } from './apple/apple-config.js';
import { appleTokenRevoker } from './apple/revoke.js';
import { InvalidEnvError, loadReplayEnv, type ReplayEnv } from './config/env.js';
import { safeError } from './logging/safe-error.js';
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

const env = envOrExit();
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'privacy-replay' } });
const api = createDatabase({ connectionString: env.API_DATABASE_URL, max: 2, applicationName: 'enduva-replay' });
const worker = createDatabase({ connectionString: env.WORKER_DATABASE_URL, max: 2, applicationName: 'enduva-replay' });
const auth = supabaseAuth(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
const storage = supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);

let exitCode = 0;
try {
  // No user IDs in the output: counts only.
  logger.info(await reconcileFromAuth(worker, auth), 'reconciled deletions and revoked sessions from Auth');
  const summary = await replayPrivacyLog({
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
    userExists: async (userId) => (await auth.getUser(userId)) !== 'not_found',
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
    error instanceof MassDeletionError
      ? `${error.count} accounts have no Auth user: check the Auth project, then confirm with account-admin reconcile --confirm-count`
      : 'privacy event log replay failed; run it again',
  );
  exitCode = 1;
} finally {
  await Promise.allSettled([api.$client.end(), worker.$client.end()]);
}
process.exit(exitCode);
