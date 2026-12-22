// drizzle-kit only generates SQL into db/migrations; the first-party runner applies it (src/migrate.ts, `pnpm db:migrate`
// locally, the one-shot `db-migrate` container in deploys). Never run `drizzle-kit push`/`migrate`. See README.md.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: '../../db/migrations',
  schemaFilter: ['app', 'catalog', 'privacy_log'],
  // `<YYYYMMDDHHMMSS>_<name>.sql`: files apply in name order.
  migrations: { prefix: 'supabase' },
  strict: true,
  verbose: true,
});
