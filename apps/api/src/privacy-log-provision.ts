// Privacy event log provisioning entrypoint (`node dist/privacy-log-provision.js`, same image as the API; ADR-0007):
// the one-shot `privacy-log-migrate` service runs it with the log database's owner credentials before the API and the
// worker start. Idempotent. Never logs a URL or password.
//
// With `WORKER_DATABASE_URL` (the main database as the worker) it also handles the binding (./privacy-log/binding.ts):
// a log it has just created is bound if the database isn't bound yet (the first deploy); if the database is bound to
// another log (the log volume was lost and the log recreated empty), it fails, and with it the deploy, before the API
// and the worker start. An existing log is only checked against the binding.
import { createDatabase, withWorkerScanTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { bindInstance, PrivacyLogMismatchError } from './privacy-log/binding.js';
import { provisionPrivacyLog } from './privacy-log/provision.js';

const ownerUrl = process.env['PRIVACY_LOG_OWNER_URL'];
const appPassword = process.env['PRIVACY_LOG_APP_PASSWORD'];
const appRole = process.env['PRIVACY_LOG_APP_ROLE'] ?? 'privacy_log_app';
const workerUrl = process.env['WORKER_DATABASE_URL'];
// Local stacks only (a log shared with the local Supabase database); never in production.
const instanceId = process.env['PRIVACY_LOG_INSTANCE_ID'] || undefined;
const missing = [
  ...(ownerUrl === undefined || ownerUrl === '' ? ['PRIVACY_LOG_OWNER_URL'] : []),
  ...(appPassword === undefined || appPassword === '' ? ['PRIVACY_LOG_APP_PASSWORD'] : []),
];
if (missing.length > 0) {
  process.stderr.write(`Invalid environment:\n${missing.map((name) => `  ${name}: is required`).join('\n')}\n`);
  process.exit(1);
}

const out = (fields: Record<string, unknown>) => JSON.stringify({ service: 'privacy-log-provision', ...fields }) + '\n';

/** Binds a log this run created; checks an existing one against the binding. */
async function handleBinding(url: string, identity: string, created: boolean): Promise<string> {
  const db = createDatabase({ connectionString: url, max: 1, applicationName: 'enduva-privacy-log-provision' });
  try {
    return await withWorkerScanTx(db, async (tx) => {
      if (created) {
        await bindInstance(tx, identity);
        return 'bound';
      }
      const { rows } = await tx.execute<{ log_instance: string }>(
        sql`select log_instance from app.privacy_log_binding`,
      );
      if (rows[0] === undefined) return 'unbound: name the expected log to the replay (ADR-0007)';
      if (rows[0].log_instance !== identity) throw new PrivacyLogMismatchError();
      return 'verified';
    });
  } finally {
    await db.$client.end();
  }
}

try {
  const { instanceId: identity, created } = await provisionPrivacyLog({
    ownerUrl: ownerUrl!,
    appRole,
    appPassword: appPassword!,
    ...(instanceId === undefined ? {} : { instanceId }),
  });
  const binding =
    workerUrl === undefined || workerUrl === ''
      ? 'not checked (WORKER_DATABASE_URL unset)'
      : await handleBinding(workerUrl, identity, created);
  process.stdout.write(out({ msg: 'privacy event log provisioned', created, binding }));
} catch (error) {
  // Error names and codes only: a message could quote the connection URL. A mismatch's message is fixed text.
  const { name, code } = error as { name?: unknown; code?: unknown };
  process.stderr.write(
    out({
      msg: error instanceof PrivacyLogMismatchError ? error.message : 'provisioning failed',
      name,
      code,
    }),
  );
  process.exit(1);
}
