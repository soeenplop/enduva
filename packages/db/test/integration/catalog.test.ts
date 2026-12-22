// Catalog checks of the role model (ADR-0002, ADR-0010 → Roles and grants on plain Postgres). They also cover tables
// added later: every table in `app` must be owned by enduva_owner with row-level security enabled and forced.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Database } from '../../src/index.js';
import { adminUrl, apiUrl, catalogUrl, openDatabase, pgCode, rolledBack, USER_A, workerUrl } from './support.js';

let admin: Database;
beforeAll(() => {
  admin = openDatabase(adminUrl());
});
afterAll(async () => {
  await admin.$client.end();
});

const query = async <T extends Record<string, unknown>>(statement: ReturnType<typeof sql>) =>
  (await admin.execute<T>(statement)).rows;

const OWNERS = ['enduva_owner', 'catalog_owner', 'privacy_log_owner', 'enduva_definer'];
const LOGINS = ['enduva_migrator', 'enduva_api_login', 'enduva_worker_login', 'food_catalog_app', 'enduva_backup'];
/** Every role of db/bootstrap.sql. */
const ROLES = [...OWNERS, ...LOGINS, 'enduva_api', 'enduva_worker'];

/** A Postgres array of the names, for `= any(…)` and `unnest(…)`. */
const names = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

describe('roles', () => {
  it('have no elevated attributes, but BYPASSRLS for the definer and the backup', async () => {
    const rows = await query(
      sql`select rolname::text as role, rolcanlogin as login, rolbypassrls as bypass,
                 rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolinherit as elevated
          from pg_roles where rolname = any(${names(ROLES)}) order by 1`,
    );
    expect(rows).toEqual(
      [...ROLES].sort().map((role) => ({
        role,
        login: LOGINS.includes(role),
        bypass: ['enduva_definer', 'enduva_backup'].includes(role),
        elevated: false,
      })),
    );
  });

  it('are the only ones besides the superuser', async () => {
    const rows = await query(
      sql`select rolname::text as role from pg_roles where rolname !~ '^pg_' and rolname <> all(${names(ROLES)})`,
    );
    expect(rows).toEqual([{ role: 'postgres' }]);
  });

  it('are members of exactly what they may switch to, without inheritance', async () => {
    const rows = await query(
      sql`select m.member::regrole::text as member, m.roleid::regrole::text as role, m.inherit_option as inherit,
                 m.set_option as set, m.admin_option as admin
          from pg_auth_members m where m.member::regrole::text !~ '^pg_' order by 1, 2`,
    );
    const set = { inherit: false, set: true, admin: false };
    expect(rows).toEqual([
      { member: 'enduva_api_login', role: 'enduva_api', ...set },
      // pg_dump reads every table; nothing it could switch to.
      { member: 'enduva_backup', role: 'pg_read_all_data', inherit: true, set: false, admin: false },
      { member: 'enduva_migrator', role: 'catalog_owner', ...set },
      { member: 'enduva_migrator', role: 'enduva_definer', ...set },
      { member: 'enduva_migrator', role: 'enduva_owner', ...set },
      { member: 'enduva_migrator', role: 'privacy_log_owner', ...set },
      { member: 'enduva_worker_login', role: 'enduva_worker', ...set },
    ]);
  });

  it('own nothing but their schemas: the definer no relation, the logins and runtime roles nothing at all', async () => {
    const rows = await query(
      sql`select distinct owner.rolname::text as owner, n.nspname::text as schema
          from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles owner on owner.oid = c.relowner
          where owner.rolname = any(${names(ROLES)}) and n.nspname !~ '^pg_'
            and n.nspname <> 'sync_test' order by 1, 2`,
    );
    expect(rows).toEqual([
      { owner: 'catalog_owner', schema: 'catalog' },
      { owner: 'enduva_migrator', schema: 'enduva_migrations' },
      { owner: 'enduva_owner', schema: 'app' },
      { owner: 'enduva_owner', schema: 'pgboss' },
      { owner: 'privacy_log_owner', schema: 'privacy_log' },
    ]);
  });

  it('may connect as logins only, and nobody may create a temporary object or anything in public', async () => {
    const rows = await query(
      sql`select r.role, has_database_privilege(r.role, current_database(), 'connect') as connect,
                 has_database_privilege(r.role, current_database(), 'temporary') as temporary,
                 has_database_privilege(r.role, current_database(), 'create') as create_schema,
                 has_schema_privilege(r.role, 'public', 'create') as create_in_public
          from unnest(${names(ROLES)}) with ordinality r(role, n) order by r.n`,
    );
    expect(rows).toEqual(
      ROLES.map((role) => ({
        role,
        connect: LOGINS.includes(role),
        temporary: false,
        create_schema: false,
        create_in_public: false,
      })),
    );
  });

  it('may use and create in exactly these schemas', async () => {
    const rows = await query<{ privilege: string }>(
      sql`select r.role || ': ' || string_agg(n.nspname || case when has_schema_privilege(r.role, n.oid, 'create')
                   then ' (create)' else '' end, ', ' order by n.nspname) as privilege
          from unnest(${names(ROLES)}) r(role), pg_namespace n
          -- sync_test: the sync suites' test-only entity (test/fixtures/sync-test-entity.sql).
          where n.nspname !~ '^pg_' and n.nspname not in ('public', 'information_schema', 'sync_test')
            and has_schema_privilege(r.role, n.oid, 'usage')
          group by r.role order by 1`,
    );
    expect(rows.map((row) => row.privilege)).toEqual([
      'catalog_owner: catalog (create), extensions',
      'enduva_api: app, catalog, enduva_migrations, extensions, privacy_log',
      'enduva_backup: app, catalog, enduva_migrations, extensions, pgboss, privacy_log',
      'enduva_definer: app (create), pgboss',
      'enduva_migrator: enduva_migrations (create)',
      'enduva_owner: app (create), pgboss (create)',
      'enduva_worker: app, catalog, extensions, pgboss, privacy_log',
      'food_catalog_app: catalog',
      'privacy_log_owner: privacy_log (create)',
    ]);
  });

  it.each([
    ['enduva_api_login', apiUrl],
    ['enduva_worker_login', workerUrl],
    ['food_catalog_app', catalogUrl],
  ])('%s can log in', async (role, url) => {
    const db = openDatabase(url());
    try {
      const { rows } = await db.execute<{ user: string }>(sql`select session_user::text as user`);
      expect(rows).toEqual([{ user: role }]);
    } finally {
      await db.$client.end();
    }
  });
});

describe('schema app', () => {
  it('holds the account tables', async () => {
    const rows = await query<{ table: string }>(
      sql`select relname::text as table from pg_class
          where relnamespace = 'app'::regnamespace and relkind in ('r', 'p') order by 1`,
    );
    expect(rows.map((row) => row.table)).toEqual([
      'account_deletions',
      'account_suspensions',
      'activities',
      'activity_analyses',
      'activity_best_efforts',
      'activity_imports',
      'activity_load',
      'activity_shares',
      'activity_streams',
      'admin_audit_log',
      'ai_quota_overrides',
      'ai_recognitions',
      'ai_usage',
      'apple_tokens',
      'auth_cutoff',
      'body_metrics',
      'coach_changes',
      'coach_messages',
      'consents',
      'custom_foods',
      'daily_active_energy',
      'daily_training_load',
      'data_exports',
      'device_links',
      'device_session_secrets',
      'devices',
      'diary_entries',
      'dishes',
      'ended_sessions',
      'entitlements',
      'exercise_translations',
      'exercises',
      'favourite_foods',
      'feature_flags',
      'health_data_purges',
      'hevy_connections',
      'hevy_exercises',
      'hevy_routines',
      'hevy_workouts',
      'medication_periods',
      'nutrition_goals',
      'overall_analyses',
      'plan_adaptations',
      'planned_sessions',
      'privacy_zones',
      'profiles',
      'recipes',
      'routine_folders',
      'routines',
      'sync_entities',
      'sync_mutations',
      'sync_state',
      'training_load_rebuild',
      'training_load_recompute',
      'training_plans',
      'user_settings',
      'user_thresholds',
      'vo2max_estimates',
      'vo2max_readings',
      'water_entries',
      'workout_analyses',
      'workout_exercises',
      'workout_load',
      'workout_load_backfill',
      'workout_sets',
      'workouts',
    ]);
  });

  it('has every table owned by enduva_owner, with row-level security enabled, forced and a policy', async () => {
    const rows = await query(
      sql`select c.relname::text as table, pg_get_userbyid(c.relowner)::text as owner,
                 c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                 exists (select from pg_policy p where p.polrelid = c.oid) as has_policy
          from pg_class c where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p')`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toEqual({ table: row.table, owner: 'enduva_owner', enabled: true, forced: true, has_policy: true });
    }
  });

  it('has every relation and function owned by enduva_owner, but the functions of enduva_definer', async () => {
    const rows = await query<{ name: string }>(
      sql`select relname::text as name from pg_class
          where relnamespace = 'app'::regnamespace and pg_get_userbyid(relowner) <> 'enduva_owner'
          union all
          select proname::text || ': ' || pg_get_userbyid(proowner) from pg_proc
          where pronamespace = 'app'::regnamespace and pg_get_userbyid(proowner) <> 'enduva_owner'
          union all
          select 'schema' from pg_namespace where nspname = 'app' and pg_get_userbyid(nspowner) <> 'enduva_owner'
          order by 1`,
    );
    expect(rows.map((row) => row.name)).toEqual([
      'active_account_user_ids: enduva_definer',
      'activity_share_owner: enduva_definer',
      'admin_set_ai_quota: enduva_definer',
      'admin_set_entitlement: enduva_definer',
      'admin_set_feature_flag: enduva_definer',
      'admin_users: enduva_definer',
      'consume_device_link: enduva_definer',
      'due_health_data_purges: enduva_definer',
      'health_data_purge_rows: enduva_definer',
      'public_activity_share: enduva_definer',
      'purge_expired_plan_drafts: enduva_definer',
      'purge_health_data: enduva_definer',
      'queue_due_hevy_syncs: enduva_definer',
      'queue_due_plan_adaptations: enduva_definer',
      'queue_hevy_sync: enduva_definer',
      'queue_hevy_webhook_sync: enduva_definer',
      'replay_health_data_purge: enduva_definer',
      'submit_activity_import: enduva_definer',
    ]);
  });

  // Those of enduva_definer (BYPASSRLS) act across users or on tables their caller may not touch:
  //   * active_account_user_ids: every account and deletion, for the worker's Auth reconciliation (ADR-0010).
  //   * activity_share_owner, public_activity_share: one active share by its high-entropy token (task 1.10a).
  //   * admin_users, admin_set_ai_quota, admin_set_entitlement, admin_set_feature_flag: the admin area (task 5.3,
  //     ADR-0012). Each refuses a caller that isn't an admin (app.is_admin()) before it reads or writes anything.
  //   * consume_device_link: a Watch link code, for an exchange that has no session yet (ADR-0005).
  //   * due_health_data_purges, purge_health_data, replay_health_data_purge: the purge after a withdrawn consent (issue
  //     #212). The worker's own delete policies allow expired tombstones only. Their shared deletion
  //     (health_data_purge_rows) isn't SECURITY DEFINER and has no EXECUTE grant.
  //   * queue_hevy_sync, queue_hevy_webhook_sync, queue_due_hevy_syncs, submit_activity_import: insert one job into
  //     pg-boss's table, which the API can't reach (#293, ADR-0003 → File import).
  // app.sync_begin() is enduva_owner's, so the owner is the only writer of the feed sequence (ADR-0004). Those of
  // catalog_owner write the Open Food Facts dataset, which the runtime roles may only read (task 3.2): the API's
  // barcode cache through one, the DACH importer (food_catalog_app) through the other.
  it('has exactly these SECURITY DEFINER functions, with a safe search path', async () => {
    const rows = await query(
      sql`select p.oid::regprocedure::text as function, pg_get_userbyid(p.proowner)::text as owner, p.proconfig as config,
                 p.provolatile as volatility,
                 array(select a.grantee::regrole::text from aclexplode(p.proacl) a
                       where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner order by 1) as execute
          from pg_proc p where p.prosecdef and p.pronamespace::regnamespace::text !~ '^pg_' order by 1`,
    );
    expect(rows).toEqual([
      {
        function: 'app.active_account_user_ids()',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.activity_share_owner(text)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.admin_set_ai_quota(uuid,integer)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.admin_set_entitlement(uuid,text,timestamp with time zone)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.admin_set_feature_flag(text,boolean)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.admin_users(text,integer,integer)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.consume_device_link(text)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.due_health_data_purges(integer)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.public_activity_share(text)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.purge_expired_plan_drafts()',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.purge_health_data(timestamp with time zone)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.queue_due_hevy_syncs(integer,integer)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.queue_due_plan_adaptations(integer)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.queue_hevy_sync()',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.queue_hevy_webhook_sync(uuid,text)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.replay_health_data_purge(timestamp with time zone)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.submit_activity_import(uuid)',
        owner: 'enduva_definer',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.sync_begin()',
        owner: 'enduva_owner',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api', 'enduva_worker'],
      },
      {
        function: 'catalog.off_import_products(jsonb,boolean)',
        owner: 'catalog_owner',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['food_catalog_app'],
      },
      {
        function: 'catalog.off_upsert_products(jsonb)',
        owner: 'catalog_owner',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
    ]);
  });

  it('reads the identity with pg_temp last on the search path', async () => {
    const rows = await query(
      sql`select p.proconfig as config from pg_proc p where p.oid = 'app.current_user_id()'::regprocedure`,
    );
    expect(rows).toEqual([{ config: ['search_path=pg_catalog, pg_temp'] }]);
  });

  it('grants both catalog readers the immutable compact helper', async () => {
    const rows = await query(
      sql`select p.provolatile as volatility,
                 has_function_privilege('enduva_api', p.oid, 'execute') as api,
                 has_function_privilege('enduva_worker', p.oid, 'execute') as worker,
                 catalog.food_search_compact('Tafel-Meerrettich Kräuter') as compact
          from pg_proc p where p.oid = 'catalog.food_search_compact(text)'::regprocedure`,
    );
    expect(rows).toEqual([{ volatility: 'i', api: true, worker: true, compact: 'tafelmeerrettichkrauter' }]);
  });

  it('grants nothing to PUBLIC, on tables, columns, functions or schemas (nor do the other schemas)', async () => {
    const rows = await query(
      sql`with schemas as (
            select oid from pg_namespace
            where nspname in ('app', 'catalog', 'privacy_log', 'pgboss', 'enduva_migrations')),
          grants as (
            select c.oid::regclass::text as name, a.grantee from pg_class c, aclexplode(c.relacl) a
            where c.relnamespace in (select oid from schemas)
            union all
            select c.oid::regclass || '.' || att.attname, a.grantee
            from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
            where c.relnamespace in (select oid from schemas)
            union all
            select p.oid::regprocedure::text, a.grantee
            from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.pronamespace in (select oid from schemas)
            union all
            select n.nspname::text, a.grantee from pg_namespace n, aclexplode(n.nspacl) a
            where n.oid in (select oid from schemas))
          select name from grants where grantee = 0`,
    );
    expect(rows).toEqual([]);
  });

  it.each([
    ['enduva_owner', 'app'],
    ['enduva_definer', 'app'],
    ['catalog_owner', 'catalog'],
    ['privacy_log_owner', 'privacy_log'],
  ])("gives %s's new functions no EXECUTE for PUBLIC", async (owner, schema) => {
    // The global default (schema-scoped defaults can't revoke it), checked on a function created like a migration
    // does and rolled back.
    const publicExecute = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql.raw(`set local role ${owner}`));
        await tx.execute(sql.raw(`create function ${schema}.acl_probe() returns int language sql as 'select 1'`));
        const { rows } = await tx.execute(
          sql`select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              where p.proname = 'acl_probe' and a.grantee = 0`,
        );
        return rows.length;
      },
    );
    expect(publicExecute).toBe(0);
  });
});

describe('schemas catalog and privacy_log', () => {
  it('belong to their own owners', async () => {
    const rows = await query(
      sql`select c.oid::regclass::text as table, pg_get_userbyid(c.relowner)::text as owner,
                 c.relrowsecurity and c.relforcerowsecurity as forced
          from pg_class c where c.relnamespace::regnamespace::text in ('catalog', 'privacy_log') and c.relkind in ('r', 'p')
          order by 1`,
    );
    expect(rows).toEqual([
      ...[
        'catalog.bls_foods',
        'catalog.bls_nutrients',
        'catalog.bls_servings',
        'catalog.bls_translations',
        'catalog.off_nutrients',
        'catalog.off_products',
        'catalog.off_servings',
        'catalog.off_translations',
        'catalog.sync_state',
      ].map((table) => ({ table, owner: 'catalog_owner', forced: true })),
      // Not per user: the worker's replay reads every account's events. Both runtime roles may only append and read.
      { table: 'privacy_log.events', owner: 'privacy_log_owner', forced: false },
    ]);
  });

  it('the privacy log refuses to change or lose an event, even for its owner', async () => {
    const change = (statement: string) =>
      rolledBack(
        (fn) => admin.transaction(fn),
        async (tx) => {
          await tx.execute(
            sql`insert into privacy_log.events (id, type, user_id) values (gen_random_uuid(), 'account_deletion', ${USER_A})`,
          );
          await tx.execute(sql`set local role privacy_log_owner`);
          return tx.execute(sql.raw(statement)).then(
            () => 'ok',
            (error: unknown) => pgCode(error),
          );
        },
      );
    expect(await change('update privacy_log.events set user_id = gen_random_uuid()')).toBe('42501');
    expect(await change('delete from privacy_log.events')).toBe('42501');
    expect(await change('truncate privacy_log.events')).toBe('42501');
  });
});

// What each role may do on another role's tables, column by column. A snapshot, so any widened grant fails here even
// before a behavioural test notices. `*` is a table-level grant.
describe('table grants', () => {
  it('are exactly the reviewed set', async () => {
    const rows = await query<{ grant: string }>(
      sql`with grants as (
            select a.grantee::regrole::text as role, a.privilege_type as privilege, c.oid::regclass::text as table, '*' as col
            from pg_class c, aclexplode(c.relacl) a
            where c.relnamespace::regnamespace::text in ('app', 'catalog', 'privacy_log') and a.grantee <> c.relowner
            union all
            select a.grantee::regrole::text, a.privilege_type, c.oid::regclass::text, att.attname::text
            from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
            where c.relnamespace::regnamespace::text in ('app', 'catalog', 'privacy_log'))
          select role || ' ' || privilege || ' ' || "table" || '(' || string_agg(col, ', ' order by col) || ')' as grant
          from grants group by role, privilege, "table" order by 1`,
    );
    expect(rows.map((row) => row.grant)).toEqual([
      'enduva_api DELETE app.activity_analyses(*)',
      'enduva_api DELETE app.activity_best_efforts(*)',
      'enduva_api DELETE app.activity_shares(*)',
      'enduva_api DELETE app.coach_changes(*)',
      'enduva_api DELETE app.coach_messages(*)',
      'enduva_api DELETE app.device_links(*)',
      'enduva_api DELETE app.exercise_translations(*)',
      'enduva_api DELETE app.exercises(*)',
      'enduva_api DELETE app.hevy_connections(*)',
      'enduva_api DELETE app.medication_periods(*)',
      'enduva_api DELETE app.nutrition_goals(*)',
      'enduva_api DELETE app.overall_analyses(*)',
      'enduva_api DELETE app.planned_sessions(*)',
      'enduva_api DELETE app.privacy_zones(*)',
      'enduva_api DELETE app.training_plans(*)',
      'enduva_api DELETE app.user_thresholds(*)',
      'enduva_api DELETE app.vo2max_estimates(*)',
      'enduva_api DELETE app.workout_analyses(*)',
      'enduva_api INSERT app.account_deletions(user_id)',
      'enduva_api INSERT app.activities(avg_cadence, avg_heart_rate, avg_speed_mps, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title, user_id)',
      'enduva_api INSERT app.activity_analyses(activity_id, requested_at, status, user_id)',
      'enduva_api INSERT app.activity_best_efforts(activity_id, bucket, distance_m, elapsed_s, level, sport, started_at, user_id)',
      'enduva_api INSERT app.activity_imports(time_zone, user_id)',
      'enduva_api INSERT app.activity_load(activity_id, activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, peak_hr_5s, stream_revision, thresholds_version, user_id)',
      'enduva_api INSERT app.activity_shares(activity_id, include_heart_rate, include_route, token, user_id)',
      'enduva_api INSERT app.activity_streams(activity_id, best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits, user_id)',
      'enduva_api INSERT app.ai_recognitions(dishes, id, input_text, photo, status, user_id)',
      'enduva_api INSERT app.ai_usage(feature, input_tokens, model_id, output_tokens, prompt, user_id)',
      'enduva_api INSERT app.apple_tokens(client_id, refresh_token_ciphertext, user_id)',
      'enduva_api INSERT app.body_metrics(external_id, id, kind, measured_at, source, time_zone, user_id, value)',
      'enduva_api INSERT app.coach_changes(card, message_id, rows, tool, user_id)',
      'enduva_api INSERT app.coach_messages(model_id, nutrition, prompt, sender, text, tools, user_id)',
      'enduva_api INSERT app.consents(consent_version, granted_source, purpose, user_id)',
      'enduva_api INSERT app.custom_foods(basis, brand, id, name, nutrients, origin, servings, user_id)',
      'enduva_api INSERT app.daily_active_energy(day, kcal, resting_kcal, user_id)',
      'enduva_api INSERT app.data_exports(user_id)',
      'enduva_api INSERT app.device_links(auth_session_id, code_hash, user_id)',
      'enduva_api INSERT app.device_session_secrets(auth_session_id, device_id, refresh_token_ciphertext, user_id)',
      'enduva_api INSERT app.devices(auth_session_id, kind, last_seen_at, name, user_id)',
      'enduva_api INSERT app.diary_entries(amount, amount_unit, date, dish_fraction, dish_id, food_ref, food_source, id, meal, name, nutrients, serving_count, serving_unit, source, user_id)',
      'enduva_api INSERT app.dishes(cooked_on, finished, id, ingredients, name, recipe_id, servings, total_grams, user_id)',
      'enduva_api INSERT app.ended_sessions(session_id, user_id)',
      'enduva_api INSERT app.exercise_translations(aliases, exercise_id, instructions, locale, name)',
      'enduva_api INSERT app.exercises(equipment, force, mechanic, owner_user_id, primary_muscles, secondary_muscles, type)',
      'enduva_api INSERT app.favourite_foods(food_ref, food_source, id, name, user_id)',
      'enduva_api INSERT app.hevy_connections(api_key_ciphertext, user_id, webhook_token_hash)',
      'enduva_api INSERT app.hevy_exercises(exercise_id, template_id, user_id)',
      'enduva_api INSERT app.hevy_routines(hevy_routine_id, hevy_updated_at, routine_id, routine_version, user_id)',
      'enduva_api INSERT app.medication_periods(custom_substance, dose_amount, dose_unit, effect, effect_value, end_date, frequency, start_date, substance, user_id)',
      'enduva_api INSERT app.nutrition_goals(active_energy_share, active_energy_window_days, activity_level, activity_source, fat_share, goal, pace_kg_per_week, protein_g_per_kg, user_id)',
      'enduva_api INSERT app.overall_analyses(status, user_id)',
      'enduva_api INSERT app.plan_adaptations(plan_id, trigger, user_id, week_start)',
      'enduva_api INSERT app.planned_sessions(completed_activity_id, completed_workout_id, completion_source, date, id, kind, notes, original_date, plan_id, routine_id, sort_order, sport, status, targets, title, user_id)',
      'enduva_api INSERT app.privacy_zones(center_lat, center_lng, label, radius_m, user_id)',
      'enduva_api INSERT app.profiles(avatar_path, birth_date, display_name, goals, height_cm, load_model, locale, onboarding_completed_at, sex, time_zone, user_id)',
      'enduva_api INSERT app.recipes(id, ingredients, name, servings, total_grams, user_id)',
      'enduva_api INSERT app.routine_folders(id, name, sort_order, user_id)',
      'enduva_api INSERT app.routines(exercises, folder_id, id, name, notes, sort_order, user_id)',
      'enduva_api INSERT app.sync_mutations(base_version, entity, entity_id, mutation_id, op, reason, result_version, status, user_id)',
      'enduva_api INSERT app.training_load_recompute(from_date, requested_at, user_id)',
      'enduva_api INSERT app.training_plans(ai_model, ai_prompt, end_date, focus, goal, id, name, source, start_date, status, user_id)',
      'enduva_api INSERT app.user_settings(health_sync, notification_prefs, theme, user_id, week_start)',
      'enduva_api INSERT app.user_thresholds(css_mps, hr_max, hr_rest, hr_zone_boundaries, lthr, source, threshold_speed_mps, user_id, valid_from)',
      'enduva_api INSERT app.vo2max_estimates(activity_id, activity_version, computed_at, method, user_id, value)',
      'enduva_api INSERT app.vo2max_readings(external_id, id, measured_at, source, time_zone, user_id, value)',
      'enduva_api INSERT app.water_entries(amount_ml, date, id, user_id)',
      'enduva_api INSERT app.workout_analyses(requested_at, status, user_id, workout_id)',
      'enduva_api INSERT app.workout_exercises(exercise_id, id, notes, sort_order, superset_group, user_id, workout_id)',
      'enduva_api INSERT app.workout_load(computed_at, intensity_factor, load_model, load_value, local_date, method, user_id, workout_id, workout_version)',
      'enduva_api INSERT app.workout_sets(completed_at, distance_m, duration_s, id, kind, reps, rir, rpe, sort_order, user_id, weight_kg, workout_exercise_id)',
      'enduva_api INSERT app.workouts(avg_heart_rate, ended_at, energy_kcal, healthkit_save_owner, healthkit_status, healthkit_workout_uuid, id, max_heart_rate, notes, recording_mode, routine_id, rpe, source, started_at, time_zone, title, user_id)',
      'enduva_api INSERT privacy_log.events(id, payload, type, user_id)',
      'enduva_api SELECT app.account_deletions(*)',
      'enduva_api SELECT app.account_suspensions(*)',
      'enduva_api SELECT app.activities(*)',
      'enduva_api SELECT app.activity_analyses(*)',
      'enduva_api SELECT app.activity_best_efforts(*)',
      'enduva_api SELECT app.activity_imports(*)',
      'enduva_api SELECT app.activity_load(*)',
      'enduva_api SELECT app.activity_shares(*)',
      'enduva_api SELECT app.activity_streams(*)',
      'enduva_api SELECT app.admin_audit_log(*)',
      'enduva_api SELECT app.ai_quota_overrides(*)',
      'enduva_api SELECT app.ai_recognitions(*)',
      'enduva_api SELECT app.ai_usage(*)',
      'enduva_api SELECT app.apple_tokens(*)',
      'enduva_api SELECT app.auth_cutoff(*)',
      'enduva_api SELECT app.body_metrics(*)',
      'enduva_api SELECT app.coach_changes(*)',
      'enduva_api SELECT app.coach_messages(*)',
      'enduva_api SELECT app.consents(*)',
      'enduva_api SELECT app.custom_foods(*)',
      'enduva_api SELECT app.daily_active_energy(*)',
      'enduva_api SELECT app.daily_training_load(*)',
      'enduva_api SELECT app.data_exports(*)',
      'enduva_api SELECT app.device_links(*)',
      'enduva_api SELECT app.device_session_secrets(device_id, end_requested_at)',
      'enduva_api SELECT app.devices(*)',
      'enduva_api SELECT app.diary_entries(*)',
      'enduva_api SELECT app.dishes(*)',
      'enduva_api SELECT app.ended_sessions(*)',
      'enduva_api SELECT app.entitlements(*)',
      'enduva_api SELECT app.exercise_translations(*)',
      'enduva_api SELECT app.exercises(*)',
      'enduva_api SELECT app.favourite_foods(*)',
      'enduva_api SELECT app.feature_flags(*)',
      'enduva_api SELECT app.hevy_connections(*)',
      'enduva_api SELECT app.hevy_exercises(*)',
      'enduva_api SELECT app.hevy_routines(*)',
      'enduva_api SELECT app.medication_periods(*)',
      'enduva_api SELECT app.nutrition_goals(*)',
      'enduva_api SELECT app.overall_analyses(*)',
      'enduva_api SELECT app.plan_adaptations(*)',
      'enduva_api SELECT app.planned_sessions(*)',
      'enduva_api SELECT app.privacy_zones(*)',
      'enduva_api SELECT app.profiles(*)',
      'enduva_api SELECT app.recipes(*)',
      'enduva_api SELECT app.routine_folders(*)',
      'enduva_api SELECT app.routines(*)',
      'enduva_api SELECT app.sync_entities(*)',
      'enduva_api SELECT app.sync_mutations(*)',
      'enduva_api SELECT app.sync_state(*)',
      'enduva_api SELECT app.training_load_rebuild(*)',
      'enduva_api SELECT app.training_load_recompute(*)',
      'enduva_api SELECT app.training_plans(*)',
      'enduva_api SELECT app.user_settings(*)',
      'enduva_api SELECT app.user_thresholds(*)',
      'enduva_api SELECT app.vo2max_estimates(*)',
      'enduva_api SELECT app.vo2max_readings(*)',
      'enduva_api SELECT app.water_entries(*)',
      'enduva_api SELECT app.workout_analyses(*)',
      'enduva_api SELECT app.workout_exercises(*)',
      'enduva_api SELECT app.workout_load(*)',
      'enduva_api SELECT app.workout_sets(*)',
      'enduva_api SELECT app.workouts(*)',
      'enduva_api SELECT catalog.bls_foods(*)',
      'enduva_api SELECT catalog.bls_nutrients(*)',
      'enduva_api SELECT catalog.bls_servings(*)',
      'enduva_api SELECT catalog.bls_translations(*)',
      'enduva_api SELECT catalog.off_nutrients(*)',
      'enduva_api SELECT catalog.off_products(*)',
      'enduva_api SELECT catalog.off_servings(*)',
      'enduva_api SELECT catalog.off_translations(*)',
      'enduva_api SELECT privacy_log.events(*)',
      'enduva_api UPDATE app.activities(avg_cadence, avg_heart_rate, avg_speed_mps, deleted_at, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title)',
      'enduva_api UPDATE app.activity_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_api UPDATE app.activity_imports(error, status)',
      'enduva_api UPDATE app.activity_load(activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, peak_hr_5s, stream_revision, thresholds_version)',
      'enduva_api UPDATE app.activity_shares(include_heart_rate, include_route)',
      'enduva_api UPDATE app.activity_streams(best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits)',
      'enduva_api UPDATE app.ai_recognitions(answers, claimed_at, completed_at, error, requested_at, status)',
      'enduva_api UPDATE app.apple_tokens(refresh_token_ciphertext)',
      'enduva_api UPDATE app.body_metrics(deleted_at, external_id, kind, measured_at, source, time_zone, value)',
      'enduva_api UPDATE app.coach_changes(rows, undone_at)',
      'enduva_api UPDATE app.consents(revoked_at, revoked_source)',
      'enduva_api UPDATE app.custom_foods(basis, brand, deleted_at, name, nutrients, origin, servings)',
      'enduva_api UPDATE app.daily_active_energy(kcal, resting_kcal)',
      'enduva_api UPDATE app.device_session_secrets(end_requested_at)',
      'enduva_api UPDATE app.devices(last_seen_at, name, revoked_at)',
      'enduva_api UPDATE app.diary_entries(amount, amount_unit, date, deleted_at, dish_fraction, dish_id, food_ref, food_source, meal, name, nutrients, serving_count, serving_unit, source)',
      'enduva_api UPDATE app.dishes(cooked_on, deleted_at, finished, ingredients, name, recipe_id, servings, total_grams)',
      'enduva_api UPDATE app.exercise_translations(aliases, instructions, name)',
      'enduva_api UPDATE app.exercises(equipment, force, mechanic, primary_muscles, secondary_muscles, type)',
      'enduva_api UPDATE app.favourite_foods(deleted_at, food_ref, food_source, name)',
      'enduva_api UPDATE app.hevy_connections(api_key_ciphertext, sync_error, webhook_token_hash)',
      'enduva_api UPDATE app.hevy_exercises(exercise_id)',
      'enduva_api UPDATE app.hevy_routines(hevy_updated_at, routine_id, routine_version)',
      'enduva_api UPDATE app.medication_periods(custom_substance, dose_amount, dose_unit, effect, effect_value, end_date, frequency, start_date, substance)',
      'enduva_api UPDATE app.nutrition_goals(active_energy_share, active_energy_window_days, activity_level, activity_source, fat_share, goal, pace_kg_per_week, protein_g_per_kg)',
      'enduva_api UPDATE app.plan_adaptations(requested_at, status, trigger)',
      'enduva_api UPDATE app.planned_sessions(completed_activity_id, completed_workout_id, completion_source, date, kind, notes, original_date, routine_id, sort_order, sport, status, targets, title)',
      'enduva_api UPDATE app.privacy_zones(center_lat, center_lng, label, radius_m)',
      'enduva_api UPDATE app.profiles(avatar_path, birth_date, display_name, food_search, goals, height_cm, hr_max_formula, load_model, locale, locale_set_at, onboarding_completed_at, sex, time_zone)',
      'enduva_api UPDATE app.recipes(deleted_at, ingredients, name, servings, total_grams)',
      'enduva_api UPDATE app.routine_folders(deleted_at, name, sort_order)',
      'enduva_api UPDATE app.routines(deleted_at, exercises, folder_id, name, notes, sort_order)',
      'enduva_api UPDATE app.training_load_recompute(from_date, requested_at)',
      'enduva_api UPDATE app.training_plans(end_date, focus, goal, name, start_date, status)',
      'enduva_api UPDATE app.user_settings(apple_status, health_sync, notification_prefs, theme, units, water_ml, week_start)',
      'enduva_api UPDATE app.user_thresholds(css_mps, hr_max, hr_rest, hr_zone_boundaries, lthr, threshold_speed_mps)',
      'enduva_api UPDATE app.vo2max_estimates(activity_version, computed_at, method, value)',
      'enduva_api UPDATE app.vo2max_readings(deleted_at, external_id, measured_at, source, time_zone, value)',
      'enduva_api UPDATE app.water_entries(amount_ml, date, deleted_at)',
      'enduva_api UPDATE app.workout_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_api UPDATE app.workout_exercises(deleted_at, exercise_id, notes, sort_order, superset_group, workout_id)',
      'enduva_api UPDATE app.workout_load(computed_at, intensity_factor, load_model, load_value, local_date, method, workout_version)',
      'enduva_api UPDATE app.workout_sets(completed_at, deleted_at, distance_m, duration_s, kind, reps, rir, rpe, sort_order, weight_kg, workout_exercise_id)',
      'enduva_api UPDATE app.workouts(avg_heart_rate, deleted_at, ended_at, energy_kcal, healthkit_save_owner, healthkit_status, healthkit_workout_uuid, max_heart_rate, notes, recording_mode, routine_id, rpe, source, started_at, time_zone, title)',
      'enduva_definer DELETE app.activities(*)',
      'enduva_definer DELETE app.activity_imports(*)',
      'enduva_definer DELETE app.ai_quota_overrides(*)',
      'enduva_definer DELETE app.ai_recognitions(*)',
      'enduva_definer DELETE app.body_metrics(*)',
      'enduva_definer DELETE app.coach_messages(*)',
      'enduva_definer DELETE app.daily_active_energy(*)',
      'enduva_definer DELETE app.daily_training_load(*)',
      'enduva_definer DELETE app.diary_entries(*)',
      'enduva_definer DELETE app.dishes(*)',
      'enduva_definer DELETE app.hevy_workouts(*)',
      'enduva_definer DELETE app.medication_periods(*)',
      'enduva_definer DELETE app.nutrition_goals(*)',
      'enduva_definer DELETE app.overall_analyses(*)',
      'enduva_definer DELETE app.plan_adaptations(*)',
      'enduva_definer DELETE app.training_plans(*)',
      'enduva_definer DELETE app.user_thresholds(*)',
      'enduva_definer DELETE app.vo2max_readings(*)',
      'enduva_definer DELETE app.water_entries(*)',
      'enduva_definer DELETE app.workout_exercises(*)',
      'enduva_definer DELETE app.workout_sets(*)',
      'enduva_definer DELETE app.workouts(*)',
      'enduva_definer INSERT app.admin_audit_log(action, actor_id, details, target_user_id)',
      'enduva_definer INSERT app.ai_quota_overrides(daily_quota, updated_by, user_id)',
      'enduva_definer INSERT app.entitlements(source, tier, user_id, valid_until)',
      'enduva_definer INSERT app.feature_flags(enabled, key, updated_by)',
      'enduva_definer INSERT app.health_data_purges(objects_removed_at, purged_before, user_id)',
      'enduva_definer INSERT app.plan_adaptations(plan_id, trigger, user_id, week_start)',
      'enduva_definer INSERT app.training_load_recompute(from_date, user_id)',
      'enduva_definer SELECT app.account_deletions(*)',
      'enduva_definer SELECT app.account_suspensions(*)',
      'enduva_definer SELECT app.activities(*)',
      'enduva_definer SELECT app.activity_imports(*)',
      'enduva_definer SELECT app.activity_shares(*)',
      'enduva_definer SELECT app.activity_streams(*)',
      'enduva_definer SELECT app.ai_quota_overrides(*)',
      'enduva_definer SELECT app.ai_recognitions(*)',
      'enduva_definer SELECT app.ai_usage(*)',
      'enduva_definer SELECT app.body_metrics(*)',
      'enduva_definer SELECT app.coach_messages(*)',
      'enduva_definer SELECT app.consents(*)',
      'enduva_definer SELECT app.daily_active_energy(*)',
      'enduva_definer SELECT app.daily_training_load(*)',
      'enduva_definer SELECT app.device_links(*)',
      'enduva_definer SELECT app.devices(*)',
      'enduva_definer SELECT app.diary_entries(*)',
      'enduva_definer SELECT app.dishes(*)',
      'enduva_definer SELECT app.ended_sessions(*)',
      'enduva_definer SELECT app.entitlements(*)',
      'enduva_definer SELECT app.feature_flags(*)',
      'enduva_definer SELECT app.health_data_purges(*)',
      'enduva_definer SELECT app.hevy_connections(*)',
      'enduva_definer SELECT app.hevy_workouts(*)',
      'enduva_definer SELECT app.medication_periods(*)',
      'enduva_definer SELECT app.nutrition_goals(*)',
      'enduva_definer SELECT app.overall_analyses(*)',
      'enduva_definer SELECT app.plan_adaptations(*)',
      'enduva_definer SELECT app.privacy_zones(*)',
      'enduva_definer SELECT app.profiles(*)',
      'enduva_definer SELECT app.sync_state(*)',
      'enduva_definer SELECT app.training_load_recompute(*)',
      'enduva_definer SELECT app.training_plans(created_at, end_date, id, start_date, status, user_id)',
      'enduva_definer SELECT app.user_thresholds(*)',
      'enduva_definer SELECT app.vo2max_readings(*)',
      'enduva_definer SELECT app.water_entries(*)',
      'enduva_definer SELECT app.workout_exercises(*)',
      'enduva_definer SELECT app.workout_sets(*)',
      'enduva_definer SELECT app.workouts(*)',
      'enduva_definer UPDATE app.activity_imports(status)',
      'enduva_definer UPDATE app.ai_quota_overrides(daily_quota, updated_at, updated_by)',
      'enduva_definer UPDATE app.device_links(consumed_at)',
      'enduva_definer UPDATE app.entitlements(tier, valid_from, valid_until)',
      'enduva_definer UPDATE app.feature_flags(enabled, updated_at, updated_by)',
      'enduva_definer UPDATE app.health_data_purges(objects_removed_at, purged_before)',
      'enduva_definer UPDATE app.profiles(height_cm)',
      'enduva_definer UPDATE app.sync_state(last_seq, purged_seq, seq_xact)',
      'enduva_definer UPDATE app.training_load_recompute(from_date)',
      'enduva_definer UPDATE app.training_plans(status)',
      'enduva_worker DELETE app.activities(*)',
      'enduva_worker DELETE app.activity_analyses(*)',
      'enduva_worker DELETE app.activity_best_efforts(*)',
      'enduva_worker DELETE app.activity_imports(*)',
      'enduva_worker DELETE app.body_metrics(*)',
      'enduva_worker DELETE app.custom_foods(*)',
      'enduva_worker DELETE app.device_session_secrets(*)',
      'enduva_worker DELETE app.diary_entries(*)',
      'enduva_worker DELETE app.dishes(*)',
      'enduva_worker DELETE app.favourite_foods(*)',
      'enduva_worker DELETE app.overall_analyses(*)',
      'enduva_worker DELETE app.profiles(*)',
      'enduva_worker DELETE app.recipes(*)',
      'enduva_worker DELETE app.routine_folders(*)',
      'enduva_worker DELETE app.routines(*)',
      'enduva_worker DELETE app.sync_mutations(*)',
      'enduva_worker DELETE app.training_load_rebuild(*)',
      'enduva_worker DELETE app.training_load_recompute(*)',
      'enduva_worker DELETE app.vo2max_estimates(*)',
      'enduva_worker DELETE app.vo2max_readings(*)',
      'enduva_worker DELETE app.water_entries(*)',
      'enduva_worker DELETE app.workout_analyses(*)',
      'enduva_worker DELETE app.workout_exercises(*)',
      'enduva_worker DELETE app.workout_load_backfill(*)',
      'enduva_worker DELETE app.workout_sets(*)',
      'enduva_worker DELETE app.workouts(*)',
      'enduva_worker INSERT app.account_deletions(user_id)',
      'enduva_worker INSERT app.account_suspensions(user_id)',
      'enduva_worker INSERT app.activities(avg_cadence, avg_heart_rate, avg_speed_mps, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title, user_id)',
      'enduva_worker INSERT app.activity_analyses(activity_id, requested_at, status, user_id)',
      'enduva_worker INSERT app.activity_best_efforts(activity_id, bucket, distance_m, elapsed_s, level, sport, started_at, user_id)',
      'enduva_worker INSERT app.activity_load(activity_id, activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, peak_hr_5s, stream_revision, thresholds_version, user_id)',
      'enduva_worker INSERT app.activity_streams(activity_id, best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits, user_id)',
      'enduva_worker INSERT app.ai_usage(feature, input_tokens, model_id, output_tokens, prompt, user_id)',
      'enduva_worker INSERT app.daily_training_load(atl, ctl, date, load, tsb, user_id)',
      'enduva_worker INSERT app.ended_sessions(session_id, user_id)',
      'enduva_worker INSERT app.entitlements(external_id, source, tier, user_id, valid_from, valid_until)',
      'enduva_worker INSERT app.exercise_translations(exercise_id, locale, name)',
      'enduva_worker INSERT app.exercises(equipment, owner_user_id, primary_muscles, secondary_muscles, type)',
      'enduva_worker INSERT app.hevy_exercises(exercise_id, template_id, user_id)',
      'enduva_worker INSERT app.hevy_workouts(hevy_updated_at, hevy_workout_id, user_id, workout_id)',
      'enduva_worker INSERT app.sync_mutations(base_version, entity, entity_id, mutation_id, op, reason, result_version, status, user_id)',
      'enduva_worker INSERT app.training_load_recompute(from_date, requested_at, user_id)',
      'enduva_worker INSERT app.user_thresholds(css_mps, hr_max, hr_rest, lthr, source, threshold_speed_mps, user_id, valid_from)',
      'enduva_worker INSERT app.vo2max_estimates(activity_id, activity_version, computed_at, method, user_id, value)',
      'enduva_worker INSERT app.workout_analyses(requested_at, status, user_id, workout_id)',
      'enduva_worker INSERT app.workout_exercises(exercise_id, id, notes, sort_order, superset_group, user_id, workout_id)',
      'enduva_worker INSERT app.workout_load(computed_at, intensity_factor, load_model, load_value, local_date, method, user_id, workout_id, workout_version)',
      'enduva_worker INSERT app.workout_sets(completed_at, distance_m, duration_s, id, kind, reps, rpe, sort_order, user_id, weight_kg, workout_exercise_id)',
      'enduva_worker INSERT app.workouts(ended_at, healthkit_save_owner, id, notes, recording_mode, source, started_at, time_zone, title, user_id)',
      'enduva_worker INSERT privacy_log.events(id, payload, type, user_id)',
      'enduva_worker SELECT app.account_deletions(*)',
      'enduva_worker SELECT app.account_suspensions(*)',
      'enduva_worker SELECT app.activities(*)',
      'enduva_worker SELECT app.activity_analyses(*)',
      'enduva_worker SELECT app.activity_best_efforts(*)',
      'enduva_worker SELECT app.activity_imports(*)',
      'enduva_worker SELECT app.activity_load(*)',
      'enduva_worker SELECT app.activity_shares(*)',
      'enduva_worker SELECT app.activity_streams(*)',
      'enduva_worker SELECT app.ai_quota_overrides(*)',
      'enduva_worker SELECT app.ai_recognitions(*)',
      'enduva_worker SELECT app.ai_usage(*)',
      'enduva_worker SELECT app.apple_tokens(*)',
      'enduva_worker SELECT app.body_metrics(*)',
      'enduva_worker SELECT app.coach_changes(*)',
      'enduva_worker SELECT app.coach_messages(*)',
      'enduva_worker SELECT app.consents(*)',
      'enduva_worker SELECT app.custom_foods(*)',
      'enduva_worker SELECT app.daily_active_energy(*)',
      'enduva_worker SELECT app.daily_training_load(*)',
      'enduva_worker SELECT app.data_exports(*)',
      'enduva_worker SELECT app.device_session_secrets(*)',
      'enduva_worker SELECT app.devices(*)',
      'enduva_worker SELECT app.diary_entries(*)',
      'enduva_worker SELECT app.dishes(*)',
      'enduva_worker SELECT app.ended_sessions(*)',
      'enduva_worker SELECT app.entitlements(*)',
      'enduva_worker SELECT app.exercise_translations(*)',
      'enduva_worker SELECT app.exercises(*)',
      'enduva_worker SELECT app.favourite_foods(*)',
      'enduva_worker SELECT app.feature_flags(*)',
      'enduva_worker SELECT app.health_data_purges(*)',
      'enduva_worker SELECT app.hevy_connections(*)',
      'enduva_worker SELECT app.hevy_exercises(*)',
      'enduva_worker SELECT app.hevy_routines(*)',
      'enduva_worker SELECT app.hevy_workouts(*)',
      'enduva_worker SELECT app.medication_periods(*)',
      'enduva_worker SELECT app.nutrition_goals(*)',
      'enduva_worker SELECT app.overall_analyses(*)',
      'enduva_worker SELECT app.plan_adaptations(*)',
      'enduva_worker SELECT app.planned_sessions(*)',
      'enduva_worker SELECT app.privacy_zones(*)',
      'enduva_worker SELECT app.profiles(*)',
      'enduva_worker SELECT app.recipes(*)',
      'enduva_worker SELECT app.routine_folders(*)',
      'enduva_worker SELECT app.routines(*)',
      'enduva_worker SELECT app.sync_mutations(*)',
      'enduva_worker SELECT app.sync_state(*)',
      'enduva_worker SELECT app.training_load_rebuild(*)',
      'enduva_worker SELECT app.training_load_recompute(*)',
      'enduva_worker SELECT app.training_plans(*)',
      'enduva_worker SELECT app.user_settings(*)',
      'enduva_worker SELECT app.user_thresholds(*)',
      'enduva_worker SELECT app.vo2max_estimates(*)',
      'enduva_worker SELECT app.vo2max_readings(*)',
      'enduva_worker SELECT app.water_entries(*)',
      'enduva_worker SELECT app.workout_analyses(*)',
      'enduva_worker SELECT app.workout_exercises(*)',
      'enduva_worker SELECT app.workout_load(*)',
      'enduva_worker SELECT app.workout_load_backfill(*)',
      'enduva_worker SELECT app.workout_sets(*)',
      'enduva_worker SELECT app.workouts(*)',
      'enduva_worker SELECT catalog.bls_nutrients(*)',
      'enduva_worker SELECT catalog.bls_translations(*)',
      'enduva_worker SELECT catalog.off_nutrients(*)',
      'enduva_worker SELECT catalog.off_products(*)',
      'enduva_worker SELECT catalog.off_translations(*)',
      'enduva_worker SELECT privacy_log.events(*)',
      'enduva_worker UPDATE app.account_deletions(completed_at)',
      'enduva_worker UPDATE app.activities(deleted_at)',
      'enduva_worker UPDATE app.activity_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_worker UPDATE app.activity_imports(activity_id, duplicate, error, format, status)',
      'enduva_worker UPDATE app.activity_load(activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, peak_hr_5s, stream_revision, thresholds_version)',
      'enduva_worker UPDATE app.activity_streams(best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits)',
      'enduva_worker UPDATE app.ai_recognitions(claimed_at, completed_at, dishes, error, estimate, items, locale, model_id, prompt, questions, refined_dishes, refined_items, status)',
      'enduva_worker UPDATE app.consents(revoked_at)',
      'enduva_worker UPDATE app.daily_training_load(atl, ctl, load, tsb)',
      'enduva_worker UPDATE app.data_exports(completed_at, expires_at, status)',
      'enduva_worker UPDATE app.device_session_secrets(end_requested_at, refresh_token_ciphertext)',
      'enduva_worker UPDATE app.devices(last_seen_at, revoked_at)',
      'enduva_worker UPDATE app.entitlements(tier, valid_from, valid_until)',
      'enduva_worker UPDATE app.health_data_purges(objects_removed_at)',
      'enduva_worker UPDATE app.hevy_connections(events_since, imported_at, sync_error, synced_at)',
      'enduva_worker UPDATE app.hevy_exercises(exercise_id)',
      'enduva_worker UPDATE app.hevy_workouts(hevy_updated_at, workout_id)',
      'enduva_worker UPDATE app.overall_analyses(completed_at, input_summary, locale, model_id, output, prompt, status)',
      'enduva_worker UPDATE app.plan_adaptations(changes, completed_at, locale, max_zone, model_id, prompt, reasons, status, summary, volume_percent)',
      'enduva_worker UPDATE app.planned_sessions(completed_activity_id, completed_workout_id, completion_source, status, targets)',
      'enduva_worker UPDATE app.profiles(avatar_path, birth_date, display_name, goals, height_cm, load_model, locale, locale_set_at, onboarding_completed_at, sex, time_zone)',
      'enduva_worker UPDATE app.sync_state(purged_seq)',
      'enduva_worker UPDATE app.training_load_recompute(from_date, requested_at)',
      'enduva_worker UPDATE app.user_settings(health_sync, notification_prefs, theme, week_start)',
      'enduva_worker UPDATE app.user_thresholds(css_mps, hr_max, hr_rest, lthr, threshold_speed_mps)',
      'enduva_worker UPDATE app.vo2max_estimates(activity_version, computed_at, method, value)',
      'enduva_worker UPDATE app.workout_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_worker UPDATE app.workout_exercises(deleted_at)',
      'enduva_worker UPDATE app.workout_load(computed_at, intensity_factor, load_model, load_value, local_date, method, workout_version)',
      'enduva_worker UPDATE app.workout_sets(deleted_at)',
      'enduva_worker UPDATE app.workouts(deleted_at, ended_at, notes, started_at, title)',
      'food_catalog_app DELETE catalog.bls_foods(*)',
      'food_catalog_app DELETE catalog.bls_nutrients(*)',
      'food_catalog_app DELETE catalog.bls_servings(*)',
      'food_catalog_app DELETE catalog.bls_translations(*)',
      'food_catalog_app DELETE catalog.off_products(*)',
      'food_catalog_app INSERT catalog.bls_foods(*)',
      'food_catalog_app INSERT catalog.bls_nutrients(*)',
      'food_catalog_app INSERT catalog.bls_servings(*)',
      'food_catalog_app INSERT catalog.bls_translations(*)',
      'food_catalog_app INSERT catalog.sync_state(*)',
      'food_catalog_app SELECT catalog.bls_foods(*)',
      'food_catalog_app SELECT catalog.bls_nutrients(*)',
      'food_catalog_app SELECT catalog.bls_servings(*)',
      'food_catalog_app SELECT catalog.bls_translations(*)',
      'food_catalog_app SELECT catalog.off_nutrients(*)',
      'food_catalog_app SELECT catalog.off_products(*)',
      'food_catalog_app SELECT catalog.off_servings(*)',
      'food_catalog_app SELECT catalog.off_translations(*)',
      'food_catalog_app SELECT catalog.sync_state(*)',
      'food_catalog_app UPDATE catalog.bls_foods(*)',
      'food_catalog_app UPDATE catalog.bls_nutrients(*)',
      'food_catalog_app UPDATE catalog.bls_servings(*)',
      'food_catalog_app UPDATE catalog.bls_translations(*)',
      'food_catalog_app UPDATE catalog.off_products(imported_at)',
      'food_catalog_app UPDATE catalog.sync_state(*)',
    ]);
  });

  it('never let a runtime role write ownership, authorisation or server-maintained columns', async () => {
    const rows = await query(
      sql`select c.relname::text as table, att.attname::text as column, r.role, p.privilege
          from pg_class c join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped,
               unnest(array['enduva_api', 'enduva_worker']) r(role), unnest(array['INSERT', 'UPDATE']) p(privilege)
          where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p')
            and has_column_privilege(r.role, c.oid, att.attnum, p.privilege)
            and (att.attname in ('role', 'version', 'change_seq', 'created_at', 'updated_at', 'granted_at', 'last_seq', 'seq_xact')
                 -- Synced tables take client-generated ids (ADR-0004), and so does an AI recognition (its id makes a
                 -- retried create idempotent, task 3.8d). The undo of a coach change puts a deleted plan or session back
                 -- under its id (#86). Every other id is the database's.
                 or (att.attname = 'id' and not (p.privilege = 'INSERT' and (exists (
                       select from pg_attribute s where s.attrelid = c.oid and s.attname = 'change_seq')
                       or (c.relname in ('ai_recognitions', 'training_plans', 'planned_sessions') and r.role = 'enduva_api'))))
                 or (p.privilege = 'UPDATE' and att.attname = 'user_id')
                 or (p.privilege = 'INSERT' and att.attname = 'revoked_at')
                 or (c.relname = 'entitlements' and r.role = 'enduva_api'))
          order by 1, 2, 3, 4`,
    );
    expect(rows).toEqual([]);
  });

  it('leave no RLS policy for enduva_worker, by name or through PUBLIC, on a table it has no grant on', async () => {
    const rows = await query<{ table: string; policy: string }>(
      sql`select c.relname::text as table, p.polname::text as policy
          from pg_policy p join pg_class c on c.oid = p.polrelid
          where c.relnamespace = 'app'::regnamespace
            -- A policy for PUBLIC (role oid 0) applies to enduva_worker too.
            and ('enduva_worker'::regrole::oid = any(p.polroles) or 0::oid = any(p.polroles))
            and not has_table_privilege('enduva_worker', c.oid, 'select, insert, update, delete')
            and not has_any_column_privilege('enduva_worker', c.oid, 'select, insert, update')
          order by 1, 2`,
    );
    expect(rows).toEqual([]);
  });

  it('delete nothing but whole accounts (the worker, through profiles), stream best efforts, expired tombstones, expired imports, expired sync log rows, threshold overrides, privacy zones, revoked shares, custom exercises, Hevy connections, nutrition goals, medication periods, training plans and planned sessions, Watch link codes and ended Watch session secrets, done load recomputes, load rebuilds and workout-load backfills, stale VO2max estimates, activity and workout analyses, failed or dropped overall analyses, and the coach chat history', async () => {
    const rows = await query(
      sql`select c.relname::text as table, r.role from pg_class c, unnest(array['enduva_api', 'enduva_worker']) r(role)
          where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p')
            and has_table_privilege(r.role, c.oid, 'delete, truncate') order by 1, 2`,
    );
    expect(rows).toEqual([
      // The sync purge of expired tombstones, limited by a restrictive policy (activities_security migration).
      { table: 'activities', role: 'enduva_worker' },
      // A deleted activity's analysis, a regenerate and a dropped analysis job (ai_analysis_security migration).
      { table: 'activity_analyses', role: 'enduva_api' },
      { table: 'activity_analyses', role: 'enduva_worker' },
      // A stream write replacing its activity's best efforts, as the writing role (activity_best_efforts).
      { table: 'activity_best_efforts', role: 'enduva_api' },
      { table: 'activity_best_efforts', role: 'enduva_worker' },
      // The import retention cleanup (activity_import_worker migration).
      { table: 'activity_imports', role: 'enduva_worker' },
      // The user revoking a public share link (shares_security migration).
      { table: 'activity_shares', role: 'enduva_api' },
      // The sync purge of expired tombstones, limited by a restrictive policy (body_metrics_security migration).
      { table: 'body_metrics', role: 'enduva_worker' },
      // The user deleting the coach chat history; the changes cascade (coach_chat_security migration).
      { table: 'coach_changes', role: 'enduva_api' },
      { table: 'coach_messages', role: 'enduva_api' },
      // The sync purge of expired tombstones, limited by a restrictive policy (diary_security migration).
      { table: 'custom_foods', role: 'enduva_worker' },
      // A Watch registration using up its link code, a new code replacing old ones, and the sign-out removing pending
      // codes (device_links_security migration, ADR-0005).
      { table: 'device_links', role: 'enduva_api' },
      // A revoked Watch's refresh token, once the worker has ended its session at Auth (auth_decoupling_security
      // migration, ADR-0010).
      { table: 'device_session_secrets', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (diary_security migration).
      { table: 'diary_entries', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (recipes_dishes_security migration).
      { table: 'dishes', role: 'enduva_worker' },
      // The user deleting a custom exercise or its names; RLS leaves the library alone (exercise_library_security).
      { table: 'exercise_translations', role: 'enduva_api' },
      { table: 'exercises', role: 'enduva_api' },
      // The sync purge of expired tombstones, limited by a restrictive policy (diary_security migration).
      { table: 'favourite_foods', role: 'enduva_worker' },
      // The user disconnecting Hevy (hevy_connections_security migration).
      { table: 'hevy_connections', role: 'enduva_api' },
      // The user removing one of their medication periods (medication_periods_security migration).
      { table: 'medication_periods', role: 'enduva_api' },
      // The user removing their nutrition goal (nutrition_goals_security migration).
      { table: 'nutrition_goals', role: 'enduva_api' },
      // Failed versions replaced by a new request, and a dropped job (overall_analyses_security migration).
      { table: 'overall_analyses', role: 'enduva_api' },
      { table: 'overall_analyses', role: 'enduva_worker' },
      // The user deleting a planned session (training_plans_security migration).
      { table: 'planned_sessions', role: 'enduva_api' },
      // The user deleting one of their privacy zones (shares_security migration).
      { table: 'privacy_zones', role: 'enduva_api' },
      { table: 'profiles', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (recipes_dishes_security migration).
      { table: 'recipes', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (strength_security migration).
      { table: 'routine_folders', role: 'enduva_worker' },
      { table: 'routines', role: 'enduva_worker' },
      // The sync purge, limited to expired rows by a restrictive policy (sync_security migration).
      { table: 'sync_mutations', role: 'enduva_worker' },
      // The recompute job removing a rebuild marker it has worked (…_trimp_load_model migration, #699).
      { table: 'training_load_rebuild', role: 'enduva_worker' },
      // The recompute job removing a request it has worked (training_load_series_security migration).
      { table: 'training_load_recompute', role: 'enduva_worker' },
      // The user deleting a training plan with its sessions (training_plans_security migration).
      { table: 'training_plans', role: 'enduva_api' },
      // The user removing a threshold override, limited to `user` rows (training_load_security migration).
      { table: 'user_thresholds', role: 'enduva_api' },
      // Refreshing an activity's VO2max estimate when none applies any more (vo2max_security migration).
      { table: 'vo2max_estimates', role: 'enduva_api' },
      { table: 'vo2max_estimates', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (vo2max_security migration).
      { table: 'vo2max_readings', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (diary_security migration).
      { table: 'water_entries', role: 'enduva_worker' },
      // A deleted workout's analysis, a regenerate and a dropped analysis job (workout_analysis_security migration).
      { table: 'workout_analyses', role: 'enduva_api' },
      { table: 'workout_analyses', role: 'enduva_worker' },
      // The sync purge of expired tombstones, limited by a restrictive policy (strength_security migration).
      { table: 'workout_exercises', role: 'enduva_worker' },
      // The recompute job removing a workout backfill marker it has worked (…_backfill_security migration).
      { table: 'workout_load_backfill', role: 'enduva_worker' },
      { table: 'workout_sets', role: 'enduva_worker' },
      { table: 'workouts', role: 'enduva_worker' },
    ]);
  });

  it('keep revocations one-way with a trigger on consents and devices', async () => {
    const rows = await query(
      sql`select tgrelid::regclass::text as table, tgenabled as enabled from pg_trigger
          where tgfoid = 'app.keep_revocation()'::regprocedure order by 1`,
    );
    expect(rows).toEqual([
      { table: 'app.consents', enabled: 'O' },
      { table: 'app.devices', enabled: 'O' },
    ]);
  });
});

// The worker's job queue (db/migrations/…_job_queue.sql): pg-boss's schema, owned by enduva_owner.
describe('schema pgboss', () => {
  it('is reachable by enduva_worker only: not by the API, the logins, the importer or PUBLIC', async () => {
    const roles = ['enduva_worker', 'enduva_api', 'enduva_api_login', 'enduva_worker_login', 'food_catalog_app'];
    const rows = await query(
      sql`select r.role, has_schema_privilege(r.role, 'pgboss', 'usage') as usage,
                 has_table_privilege(r.role, 'pgboss.job', 'select, insert, update, delete') as jobs,
                 has_schema_privilege(r.role, 'pgboss', 'create') as can_create
          from unnest(array[${sql.join(
            roles.map((role) => sql`${role}`),
            sql`, `,
          )}]::text[]) with ordinality r(role, n) order by r.n`,
    );
    expect(rows).toEqual(
      roles.map((role) => ({
        role,
        usage: role === 'enduva_worker',
        jobs: role === 'enduva_worker',
        can_create: false,
      })),
    );
    const publicFunctions = await query(
      sql`select p.oid::regprocedure::text from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.pronamespace = 'pgboss'::regnamespace and a.grantee = 0`,
    );
    expect(publicFunctions).toEqual([]);
  });

  it('has the smoke queue the worker checks at start, the activity import and the Hevy sync queue', async () => {
    expect(await query(sql`select name, policy from pgboss.queue order by name`)).toEqual([
      { name: 'activity-import', policy: 'standard' },
      { name: 'hevy-sync', policy: 'stately' },
      { name: 'smoke', policy: 'standard' },
    ]);
  });
});
