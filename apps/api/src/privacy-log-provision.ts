// Privacy event log provisioning entrypoint (`node dist/privacy-log-provision.js`, same image as the API; ADR-0007):
// the one-shot `privacy-log-migrate` service runs it with the log database's owner credentials before the API and the
// worker start. Idempotent. Never logs a URL or password.
import { provisionPrivacyLog } from './privacy-log/provision.js';

const ownerUrl = process.env['PRIVACY_LOG_OWNER_URL'];
const appPassword = process.env['PRIVACY_LOG_APP_PASSWORD'];
const appRole = process.env['PRIVACY_LOG_APP_ROLE'] ?? 'privacy_log_app';
const missing = [
  ...(ownerUrl === undefined || ownerUrl === '' ? ['PRIVACY_LOG_OWNER_URL'] : []),
  ...(appPassword === undefined || appPassword === '' ? ['PRIVACY_LOG_APP_PASSWORD'] : []),
];
if (missing.length > 0) {
  process.stderr.write(`Invalid environment:\n${missing.map((name) => `  ${name}: is required`).join('\n')}\n`);
  process.exit(1);
}

try {
  // PRIVACY_LOG_INSTANCE_ID: local stacks only (a log shared with the local Supabase database); never in production.
  const instanceId = process.env['PRIVACY_LOG_INSTANCE_ID'] || undefined;
  await provisionPrivacyLog({
    ownerUrl: ownerUrl!,
    appRole,
    appPassword: appPassword!,
    ...(instanceId === undefined ? {} : { instanceId }),
  });
  process.stdout.write(
    `${JSON.stringify({ service: 'privacy-log-provision', msg: 'privacy event log provisioned' })}\n`,
  );
} catch (error) {
  // Error names and codes only: a message could quote the connection URL.
  const { name, code } = error as { name?: unknown; code?: unknown };
  process.stderr.write(
    `${JSON.stringify({ service: 'privacy-log-provision', msg: 'provisioning failed', name, code })}\n`,
  );
  process.exit(1);
}
