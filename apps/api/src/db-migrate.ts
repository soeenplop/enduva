// Database migration entrypoint (`node dist/db-migrate.js`, same image as the API; ADR-0010 → Migrations and tooling):
// the one-shot `db-migrate` container, which must succeed before the API and the worker start. It creates the database,
// roles and schemas and applies the missing migrations; running it again changes nothing. The only process that gets the
// superuser's URL and every login's password, all never logged. Exit code 0: migrated; 1: failed, nothing half-applied.
import { type LoginRole, migrateDatabase, MigrationError } from '@enduva/db/migrate';
import { pino } from 'pino';

import { safeError } from './logging/safe-error.js';

const PASSWORD_VARIABLES: Readonly<Record<LoginRole, string>> = {
  enduva_migrator: 'DB_MIGRATOR_PASSWORD',
  enduva_api_login: 'DB_API_PASSWORD',
  enduva_worker_login: 'DB_WORKER_PASSWORD',
  food_catalog_app: 'FOOD_CATALOG_APP_PASSWORD',
  enduva_backup: 'DB_BACKUP_PASSWORD',
};

const logger = pino({ base: { service: 'db-migrate' } });

function required(name: string): string {
  const value = process.env[name];
  if (value !== undefined && value !== '') return value;
  logger.error(`${name} is not set`);
  return process.exit(1);
}

try {
  const applied = await migrateDatabase({
    adminUrl: required('DB_ADMIN_URL'),
    passwords: Object.fromEntries(
      Object.entries(PASSWORD_VARIABLES).map(([role, name]) => [role, required(name)]),
    ) as Record<LoginRole, string>,
    sqlDir: required('DB_SQL_DIR'),
    log: (message) => logger.info(message),
  });
  logger.info({ applied: applied.length }, 'database migrated');
} catch (error) {
  // A migration error names the file and Postgres' message: schema objects, never a password.
  if (error instanceof MigrationError) logger.error(error.message);
  else logger.error({ err: safeError(error) }, 'database migration failed');
  process.exit(1);
}
