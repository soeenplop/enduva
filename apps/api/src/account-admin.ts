// Operator commands for accounts (`node dist/account-admin.js <command>`, same image and environment as the worker;
// ADR-0010 → Operator actions). They replace edits in the Supabase dashboard, which our database no longer sees:
//
//   delete <user-id>                    marks the account for deletion at Auth (ban + marker) and records the deletion;
//                                       the worker purges it as if the user had asked.
//   suspend <user-id>                   bans the user at Auth and records the suspension; the session check refuses
//                                       the account from then on.
//   reconcile [--confirm-count <n>]     one Auth reconciliation run (src/account-deletion/auth-reconcile.ts); with
//                                       the count confirmed when the mass-deletion guard stopped the worker's run.
//
// Exit code 0: done; 1: failed (or the guard stopped the run), run it again; 2: usage.
import { createDatabase, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { pino } from 'pino';

import { supabaseAuth } from './account-deletion/auth-admin.js';
import { MassDeletionError, reconcileFromAuth } from './account-deletion/auth-reconcile.js';
import { lockAccountStatus } from './account-deletion/purge.js';
import { ensureDeletionMarker } from './account-deletion/reconcile.js';
import { banAtAuth, markDeletionAtAuth } from './auth/revocation-mirror.js';
import { InvalidEnvError, loadWorkerEnv, type WorkerEnv } from './config/env.js';
import { safeError } from './logging/safe-error.js';

const USAGE = 'usage: account-admin delete <user-id> | suspend <user-id> | reconcile [--confirm-count <n>]\n';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function usage(): never {
  process.stderr.write(USAGE);
  return process.exit(2);
}

function envOrExit(): WorkerEnv {
  try {
    return loadWorkerEnv(process.env);
  } catch (error) {
    if (!(error instanceof InvalidEnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return process.exit(1);
  }
}

const [command, ...args] = process.argv.slice(2);
const userId = command === 'delete' || command === 'suspend' ? args[0] : undefined;
if (userId !== undefined && (args.length !== 1 || !uuidPattern.test(userId))) usage();
let confirmCount: number | undefined;
if (command === 'reconcile') {
  if (args.length === 2 && args[0] === '--confirm-count' && /^\d+$/.test(args[1] ?? '')) confirmCount = Number(args[1]);
  else if (args.length !== 0) usage();
} else if (userId === undefined) usage();

const env = envOrExit();
if (env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined) {
  process.stderr.write('account-admin needs SUPABASE_URL and SUPABASE_SECRET_KEY\n');
  process.exit(1);
}
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'account-admin' } });
const db = createDatabase({ connectionString: env.DATABASE_URL, max: 2, applicationName: 'enduva-account-admin' });
const auth = supabaseAuth(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);

let exitCode = 0;
try {
  if (command === 'delete' && userId !== undefined) {
    // At Auth first, under the account lock like every writer of the user's Auth metadata: from then on Auth refuses
    // the user, and a restore of the database can't bring the account back.
    await ensureDeletionMarker(db, userId, () => markDeletionAtAuth(auth, userId, new Date()));
    logger.info('deletion recorded; the worker purges the account');
  } else if (command === 'suspend' && userId !== undefined) {
    await withWorkerTx(db, userId, async (tx) => {
      await lockAccountStatus(tx, 'exclusive');
      await banAtAuth(auth, userId);
      await tx.execute(sql`insert into app.account_suspensions (user_id) values (app.current_user_id())
                           on conflict do nothing`);
    });
    logger.info('suspension recorded');
  } else {
    logger.info(await reconcileFromAuth(db, auth, confirmCount === undefined ? {} : { confirmCount }), 'reconciled');
  }
} catch (error) {
  if (error instanceof MassDeletionError)
    logger.error({ gone: error.count }, 'accounts without an Auth user exceed the guard; rerun with --confirm-count');
  else logger.error({ err: safeError(error) }, 'account-admin failed; run it again');
  exitCode = 1;
} finally {
  await db.$client.end();
}
process.exit(exitCode);
