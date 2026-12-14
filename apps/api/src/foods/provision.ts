import { readFile } from 'node:fs/promises';

import pg from 'pg';

import { FOOD_CATALOG_ROLE } from '../config/env.js';

// Replay the catalog migrations from Supabase to keep the schema and writers identical on both databases.
// The package-serving migration also changes diary_entries, so only its catalog statements run here.
const MIGRATIONS = [
  '20261206194052_food_catalog_extensions.sql',
  '20261206194055_food_catalog.sql',
  '20261206194057_food_catalog_security.sql',
  '20261206220000_food_search_unaccent.sql',
  '20261207153255_off_search_key.sql',
  '20261207153256_open_food_facts.sql',
  '20261207153258_open_food_facts_security.sql',
  '20261207214717_off_looked_up_at.sql',
  '20261207214718_off_looked_up_at_security.sql',
  '20261209143542_off_nutrition_basis.sql',
  '20261209150934_package_serving_unit.sql',
  '20261209150944_off_servings_mapping.sql',
  '20261210113444_food_search_compact.sql',
  '20261210113445_off_search_compact.sql',
] as const;

const PROVISION_LOCK = 7_301_014;

/** Only the one-shot service connects as the database bootstrap user. */
export async function provisionFoodCatalog({
  ownerUrl,
  appPassword,
  migrations = new URL('../../../../supabase/migrations/', import.meta.url),
}: {
  readonly ownerUrl: string;
  readonly appPassword: string;
  readonly migrations?: URL;
}): Promise<void> {
  if (appPassword.length < 16) throw new TypeError('The runtime role password must be at least 16 characters');
  const client = new pg.Client({ connectionString: ownerUrl, application_name: 'enduva-food-catalog-provision' });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [PROVISION_LOCK]);
    // The role names mirror Supabase's migration roles. The runtime inherits only the catalog grants of enduva_api.
    await client.query(`
      do $$
      begin
        if not exists (select from pg_roles where rolname = 'enduva_owner') then create role enduva_owner; end if;
        if not exists (select from pg_roles where rolname = 'enduva_api') then create role enduva_api; end if;
        if not exists (select from pg_roles where rolname = 'enduva_worker') then create role enduva_worker; end if;
        if not exists (select from pg_roles where rolname = '${FOOD_CATALOG_ROLE}') then
          create role ${FOOD_CATALOG_ROLE};
        end if;
      end $$;
      create schema if not exists extensions;
      create schema if not exists app authorization enduva_owner;
      create schema if not exists catalog_migrations;
      create table if not exists catalog_migrations.applied (name text primary key);
      revoke all on schema app, extensions, catalog_migrations from public;
      revoke create on schema public from public;
      grant usage on schema app to enduva_api, enduva_worker;
      grant enduva_api to ${FOOD_CATALOG_ROLE} with inherit true, set false;
    `);
    const applied = await client.query<{ name: string }>('select name from catalog_migrations.applied');
    const previous = new Set(applied.rows.map(({ name }) => name));
    for (const migration of MIGRATIONS) {
      if (previous.has(migration)) continue;
      const source = await readFile(new URL(migration, migrations), 'utf8');
      const statements =
        migration === '20261209150934_package_serving_unit.sql'
          ? source
              .split('--> statement-breakpoint')
              .filter((statement) => !statement.includes('"diary_entries"'))
              .join('\n')
          : source;
      await client.query(statements);
      await client.query('insert into catalog_migrations.applied (name) values ($1)', [migration]);
    }
    // Optional presentation metadata written by the dedicated catalog sync, never by app clients.
    await client.query('alter table app.off_products add column if not exists display jsonb');
    const { rows } = await client.query<{ password: string; privileges: string }>(
      `select
        format('alter role %I login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L',
          $1::text, $2::text) as password,
        format('revoke all on database %I from public; grant connect on database %I to %I',
          current_database(), current_database(), $1::text) as privileges`,
      [FOOD_CATALOG_ROLE, appPassword],
    );
    await client.query(rows[0]!.password);
    await client.query(rows[0]!.privileges);
    await client.query('commit');
  } finally {
    await client.end();
  }
}
