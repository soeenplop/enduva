// Catalog checks of the role model (ADR-0002). They also cover tables added later: every table in `app` must be
// owned by enduva_owner with row-level security enabled and forced, and nothing in `app` may be reachable by the
// Data API roles.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, withUserTx } from '../../src/index.js';
import { adminUrl, apiUrl, claimsFor, openDatabase, rolledBack, USER_A, USER_B, workerUrl } from './support.js';

let admin: Database;
beforeAll(() => {
  admin = openDatabase(adminUrl());
});
afterAll(async () => {
  await admin.$client.end();
});

const query = async <T extends Record<string, unknown>>(statement: ReturnType<typeof sql>) =>
  (await admin.execute<T>(statement)).rows;

const DATA_API_ROLES = ['anon', 'authenticated', 'service_role'];

describe('roles', () => {
  it.each([
    ['enduva_owner', false],
    ['enduva_api', false],
    ['enduva_worker', false],
    ['enduva_api_login', true],
    ['enduva_worker_login', true],
  ])('%s has no elevated attributes (login: %s)', async (role, canLogin) => {
    const rows = await query(
      sql`select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolcanlogin
          from pg_roles where rolname = ${role}`,
    );
    expect(rows).toEqual([
      {
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolinherit: false,
        rolcanlogin: canLogin,
      },
    ]);
  });

  // The migration role (postgres) also holds ADMIN OPTION on every role it created, without SET or INHERIT.
  it('gives each login exactly its own role, without inheritance', async () => {
    const rows = await query(
      sql`select m.roleid::regrole::text as role, m.member::regrole::text as member, m.inherit_option, m.set_option
          from pg_auth_members m
          where m.member::regrole::text like 'enduva\\_%'
             or (m.roleid::regrole::text in ('enduva_api', 'enduva_worker') and (m.inherit_option or m.set_option))
          order by 1, 2`,
    );
    expect(rows).toEqual([
      { role: 'enduva_api', member: 'enduva_api_login', inherit_option: false, set_option: true },
      { role: 'enduva_worker', member: 'enduva_worker_login', inherit_option: false, set_option: true },
    ]);
  });

  it.each([
    ['enduva_api_login', apiUrl],
    ['enduva_worker_login', workerUrl],
  ])('%s can log in through the pooler', async (role, url) => {
    const db = openDatabase(url('pooler'));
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
      'ai_recognitions',
      'ai_usage',
      'apple_tokens',
      'auth_cutoff',
      'bls_foods',
      'bls_nutrients',
      'bls_servings',
      'bls_translations',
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
      'health_data_purges',
      'hevy_connections',
      'hevy_exercises',
      'hevy_routines',
      'hevy_workouts',
      'medication_periods',
      'nutrition_goals',
      'off_nutrients',
      'off_products',
      'off_servings',
      'off_translations',
      'overall_analyses',
      'planned_sessions',
      'privacy_log_binding',
      'privacy_zones',
      'profiles',
      'recipes',
      'routine_folders',
      'routines',
      'sync_entities',
      'sync_mutations',
      'sync_state',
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

  it('has every relation and function owned by enduva_owner, and the schema by the migration role', async () => {
    const rows = await query(
      sql`select 'relation' as kind, relname::text as name from pg_class
          where relnamespace = 'app'::regnamespace and pg_get_userbyid(relowner) <> 'enduva_owner'
          union all
          select 'function', proname::text from pg_proc
          where pronamespace = 'app'::regnamespace and pg_get_userbyid(proowner) <> 'enduva_owner'
            and oid not in ('app.auth_session_active()'::regprocedure, 'app.apple_subject()'::regprocedure,
                            'app.consume_device_link(text)'::regprocedure,
                            'app.end_current_session()'::regprocedure,
                            'app.end_revoked_device_session()'::regprocedure,
                            'app.due_health_data_purges(integer)'::regprocedure,
                            'app.purge_health_data(timestamptz)'::regprocedure,
                            'app.replay_health_data_purge(timestamptz)'::regprocedure,
                            'app.health_data_purge_rows(uuid,timestamptz)'::regprocedure,
                                                        'app.lock_device_link_issuer(uuid)'::regprocedure,
                            'app.public_activity_share(text)'::regprocedure,
                            'app.activity_share_owner(text)'::regprocedure,
                            'app.active_account_user_ids()'::regprocedure,
                            'app.queue_due_hevy_syncs(integer,integer)'::regprocedure,
                            'app.queue_hevy_sync()'::regprocedure,
                            'app.queue_hevy_webhook_sync(uuid,text)'::regprocedure,
                            'app.submit_activity_import(uuid)'::regprocedure)
          union all
          select 'schema', nspname::text from pg_namespace
          where nspname = 'app' and pg_get_userbyid(nspowner) like 'enduva\\_%'`,
    );
    expect(rows).toEqual([]);
  });

  // The session check and the Apple identity lookup read Supabase's `auth` schema, which only the migration role can
  // (ADR-0002 → Session check).
  // The sequence allocator is the third: owned by enduva_owner, so it is the only writer of the feed sequence
  // (ADR-0004). The import submit is the fourth: it writes pg-boss's job table, which belongs to the migration role
  // (ADR-0003 → File import). The public share lookup is the fifth: owned by postgres to verify auth.users and look up
  // a single active share by high-entropy token without widening RLS on any table (task 1.10a). The Watch link-code
  // consume is the sixth: owned by postgres to find a code across users and read the account's email and status in
  // auth.users for an exchange that has no session yet (ADR-0005). The seventh is the trigger that deletes a revoked
  // device's session in auth.sessions, which only the migration role may write (ADR-0005 → Revocation); as a trigger
  // function it has no EXECUTE grant. The eighth and ninth also touch auth.sessions for the Watch link (ADR-0005 →
  // Revocation): registration checks and locks the issuing iPhone session, and the iPhone's revoke-all ends its own.
  // The tenth queues a user's Hevy sync in pg-boss's job table, like the import submit (#293).
  // The eleventh and twelfth write the Open Food Facts dataset, which the runtime roles may only read (task 3.2), owned
  // by enduva_owner, the only role with a write policy on `off_*`: the API's barcode cache goes through the eleventh,
  // the DACH importer (migration role) through the twelfth, which no runtime role may execute. The thirteenth and
  // fourteenth serve Hevy's sync (#293): the webhook, which has no session, queues the sync of the connection with that
  // webhook id and token hash, and the worker's poll queues the syncs that are due. The fifteenth to seventeenth are the
  // health-data purge after a withdrawn consent (issue #212): the worker finds the users who are due across users,
  // purges one user's health data, which it may not delete otherwise (its delete policies allow expired tombstones
  // only), and the replay applies a logged purge. Their shared deletion (app.health_data_purge_rows) is owned by the
  // migration role too but isn't SECURITY DEFINER and has no EXECUTE grant. The eighteenth and nineteenth replace reads
  // of `auth` (ADR-0010): the public share endpoint looks up a share's owner to check them at Auth, and the worker's
  // Auth reconciliation lists the user IDs of every account and deletion.
  it('has exactly nineteen SECURITY DEFINER functions with a safe search path', async () => {
    const rows = await query(
      sql`select p.oid::regprocedure::text as function, pg_get_userbyid(p.proowner)::text as owner, p.proconfig as config,
                 p.provolatile as volatility,
                 array(select a.grantee::regrole::text from aclexplode(p.proacl) a
                       where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner order by 1) as execute
          from pg_proc p where p.pronamespace = 'app'::regnamespace and p.prosecdef order by 1`,
    );
    expect(rows).toEqual([
      {
        function: 'app.active_account_user_ids()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.activity_share_owner(text)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.apple_subject()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.auth_session_active()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.consume_device_link(text)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.due_health_data_purges(integer)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.end_current_session()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.end_revoked_device_session()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: [],
      },
      {
        function: 'app.lock_device_link_issuer(uuid)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.off_import_products(jsonb,boolean)',
        owner: 'enduva_owner',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: [],
      },
      {
        function: 'app.off_upsert_products(jsonb)',
        owner: 'enduva_owner',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.public_activity_share(text)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 's',
        execute: ['enduva_api'],
      },
      {
        function: 'app.purge_health_data(timestamp with time zone)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.queue_due_hevy_syncs(integer,integer)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.queue_hevy_sync()',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.queue_hevy_webhook_sync(uuid,text)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_api'],
      },
      {
        function: 'app.replay_health_data_purge(timestamp with time zone)',
        owner: 'postgres',
        config: ['search_path=pg_catalog, pg_temp'],
        volatility: 'v',
        execute: ['enduva_worker'],
      },
      {
        function: 'app.submit_activity_import(uuid)',
        owner: 'postgres',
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
    ]);
  });

  it('runs the session check and its helper with pg_temp last on the search path', async () => {
    const rows = await query(
      sql`select p.proname::text as function, p.proconfig as config from pg_proc p
          where p.oid in ('app.auth_session_active()'::regprocedure, 'app.current_user_id()'::regprocedure,
                          'app.apple_subject()'::regprocedure) order by 1`,
    );
    expect(rows).toEqual([
      { function: 'apple_subject', config: ['search_path=pg_catalog, pg_temp'] },
      { function: 'auth_session_active', config: ['search_path=pg_catalog, pg_temp'] },
      { function: 'current_user_id', config: ['search_path=pg_catalog, pg_temp'] },
    ]);
  });

  // Temporary types come first on an empty search path; a caller's domain must not take over the casts that run with
  // postgres' rights in the session check.
  it("can't have its casts shadowed by the caller's temporary types", async () => {
    const api = openDatabase(apiUrl('direct'));
    try {
      const result = await rolledBack(
        (fn) => withUserTx(api, claimsFor(USER_A), fn),
        async (tx) => {
          for (const type of ['uuid', 'jsonb', 'bool', 'text'])
            await tx.execute(sql.raw(`create domain pg_temp.${type} as pg_catalog.text check (false)`));
          await tx.execute(
            sql`select set_config('request.jwt.claims', ${JSON.stringify({ ...claimsFor(USER_A), session_id: USER_B })}, true)`,
          );
          const { rows } = await tx.execute<{ active: boolean; user_id: string }>(
            sql`select app.auth_session_active() as active, app.current_user_id() as user_id`,
          );
          return rows;
        },
      );
      expect(result).toEqual([{ active: false, user_id: USER_A }]);
    } finally {
      await api.$client.end();
    }
  });

  it.each(DATA_API_ROLES)('is unreachable for %s', async (role) => {
    const rows = await query(
      sql`select has_schema_privilege(${role}, 'app', 'usage') as schema_usage,
                 bool_or(has_table_privilege(${role}, c.oid, 'select, insert, update, delete, truncate, references, trigger')) as table_privilege,
                 bool_or(has_any_column_privilege(${role}, c.oid, 'select, insert, update, references')) as column_privilege,
                 (select bool_or(has_function_privilege(${role}, p.oid, 'execute')) from pg_proc p
                  where p.pronamespace = 'app'::regnamespace) as function_privilege
          from pg_class c where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    expect(rows).toEqual([
      { schema_usage: false, table_privilege: false, column_privilege: false, function_privilege: false },
    ]);
  });

  it('grants both catalog readers the immutable compact helper', async () => {
    const rows = await query(
      sql`select p.provolatile as volatility,
                 has_function_privilege('enduva_api', p.oid, 'execute') as api,
                 has_function_privilege('enduva_worker', p.oid, 'execute') as worker,
                 app.food_search_compact('Tafel-Meerrettich Kräuter') as compact
          from pg_proc p where p.oid = 'app.food_search_compact(text)'::regprocedure`,
    );
    expect(rows).toEqual([{ volatility: 'i', api: true, worker: true, compact: 'tafelmeerrettichkrauter' }]);
  });

  it('grants nothing to PUBLIC or a Data API role, on tables, columns, functions or the schema', async () => {
    const rows = await query(
      sql`with grants as (
            select c.relname::text as name, a.grantee from pg_class c, aclexplode(c.relacl) a
            where c.relnamespace = 'app'::regnamespace
            union all
            select c.relname || '.' || att.attname, a.grantee
            from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
            where c.relnamespace = 'app'::regnamespace
            union all
            select p.proname::text, a.grantee from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where p.pronamespace = 'app'::regnamespace
            union all
            select n.nspname::text, a.grantee from pg_namespace n, aclexplode(n.nspacl) a where n.nspname = 'app')
          select name, case grantee when 0 then 'public' else grantee::regrole::text end as grantee from grants
          where grantee = 0 or grantee::regrole::text in ('anon', 'authenticated', 'service_role')`,
    );
    expect(rows).toEqual([]);
  });

  it("gives enduva_owner's new functions no EXECUTE for PUBLIC", async () => {
    // The global default (schema-scoped defaults can't revoke it), checked on a function created like a migration
    // does and rolled back.
    const acl = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql`set local role enduva_owner`);
        await tx.execute(sql`create function app.default_acl_probe() returns int language sql as 'select 1'`);
        const { rows } = await tx.execute<{ owner: string; public_execute: boolean }>(
          sql`select pg_get_userbyid(p.proowner)::text as owner,
                     exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                             where a.grantee = 0) as public_execute
              from pg_proc p where p.oid = 'app.default_acl_probe()'::regprocedure`,
        );
        return rows;
      },
    );
    expect(acl).toEqual([{ owner: 'enduva_owner', public_execute: false }]);
  });
});

// What each runtime role may do, column by column (supabase/migrations/…_account_security.sql). A snapshot, so any
// widened grant fails here even before a behavioural test notices. `*` is a table-level grant.
describe('runtime role grants', () => {
  it('are exactly the reviewed set', async () => {
    const rows = await query<{ grant: string }>(
      sql`with grants as (
            select a.grantee::regrole::text as role, a.privilege_type as privilege, c.relname::text as table, '*' as col
            from pg_class c, aclexplode(c.relacl) a
            where c.relnamespace = 'app'::regnamespace and a.grantee::regrole::text in ('enduva_api', 'enduva_worker')
            union all
            select a.grantee::regrole::text, a.privilege_type, c.relname::text, att.attname::text
            from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
            where c.relnamespace = 'app'::regnamespace and a.grantee::regrole::text in ('enduva_api', 'enduva_worker'))
          select role || ' ' || privilege || ' ' || "table" || '(' || string_agg(col, ', ' order by col) || ')' as grant
          from grants group by role, privilege, "table" order by 1`,
    );
    expect(rows.map((row) => row.grant)).toEqual([
      'enduva_api DELETE activity_analyses(*)',
      'enduva_api DELETE activity_best_efforts(*)',
      'enduva_api DELETE activity_shares(*)',
      'enduva_api DELETE coach_changes(*)',
      'enduva_api DELETE coach_messages(*)',
      'enduva_api DELETE device_links(*)',
      'enduva_api DELETE exercise_translations(*)',
      'enduva_api DELETE exercises(*)',
      'enduva_api DELETE hevy_connections(*)',
      'enduva_api DELETE medication_periods(*)',
      'enduva_api DELETE nutrition_goals(*)',
      'enduva_api DELETE overall_analyses(*)',
      'enduva_api DELETE planned_sessions(*)',
      'enduva_api DELETE privacy_zones(*)',
      'enduva_api DELETE training_plans(*)',
      'enduva_api DELETE user_thresholds(*)',
      'enduva_api DELETE vo2max_estimates(*)',
      'enduva_api DELETE workout_analyses(*)',
      'enduva_api INSERT account_deletions(user_id)',
      'enduva_api INSERT activities(avg_cadence, avg_heart_rate, avg_speed_mps, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title, user_id)',
      'enduva_api INSERT activity_analyses(activity_id, requested_at, status, user_id)',
      'enduva_api INSERT activity_best_efforts(activity_id, distance_m, elapsed_s, sport, user_id)',
      'enduva_api INSERT activity_imports(time_zone, user_id)',
      'enduva_api INSERT activity_load(activity_id, activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, stream_revision, thresholds_version, user_id)',
      'enduva_api INSERT activity_shares(activity_id, include_heart_rate, include_route, token, user_id)',
      'enduva_api INSERT activity_streams(activity_id, best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits, user_id)',
      'enduva_api INSERT ai_recognitions(dishes, id, input_text, photo, status, user_id)',
      'enduva_api INSERT ai_usage(feature, input_tokens, model_id, output_tokens, prompt, user_id)',
      'enduva_api INSERT apple_tokens(client_id, refresh_token_ciphertext, user_id)',
      'enduva_api INSERT body_metrics(external_id, id, kind, measured_at, source, time_zone, user_id, value)',
      'enduva_api INSERT coach_changes(card, message_id, rows, tool, user_id)',
      'enduva_api INSERT coach_messages(model_id, nutrition, prompt, sender, text, tools, user_id)',
      'enduva_api INSERT consents(consent_version, granted_source, purpose, user_id)',
      'enduva_api INSERT custom_foods(basis, brand, id, name, nutrients, origin, servings, user_id)',
      'enduva_api INSERT daily_active_energy(day, kcal, resting_kcal, user_id)',
      'enduva_api INSERT data_exports(user_id)',
      'enduva_api INSERT device_links(auth_session_id, code_hash, user_id)',
      'enduva_api INSERT device_session_secrets(auth_session_id, device_id, refresh_token_ciphertext, user_id)',
      'enduva_api INSERT devices(auth_session_id, kind, last_seen_at, name, user_id)',
      'enduva_api INSERT diary_entries(amount, amount_unit, date, dish_fraction, dish_id, food_ref, food_source, id, meal, name, nutrients, serving_count, serving_unit, source, user_id)',
      'enduva_api INSERT dishes(cooked_on, finished, id, ingredients, name, recipe_id, servings, total_grams, user_id)',
      'enduva_api INSERT ended_sessions(session_id, user_id)',
      'enduva_api INSERT exercise_translations(aliases, exercise_id, instructions, locale, name)',
      'enduva_api INSERT exercises(equipment, force, mechanic, owner_user_id, primary_muscles, secondary_muscles, type)',
      'enduva_api INSERT favourite_foods(food_ref, food_source, id, name, user_id)',
      'enduva_api INSERT hevy_connections(api_key_ciphertext, user_id, webhook_token_hash)',
      'enduva_api INSERT hevy_exercises(exercise_id, template_id, user_id)',
      'enduva_api INSERT hevy_routines(hevy_routine_id, hevy_updated_at, routine_id, routine_version, user_id)',
      'enduva_api INSERT medication_periods(custom_substance, dose_amount, dose_unit, effect, effect_value, end_date, frequency, start_date, substance, user_id)',
      'enduva_api INSERT nutrition_goals(active_energy_share, active_energy_window_days, activity_level, activity_source, fat_share, goal, pace_kg_per_week, protein_g_per_kg, user_id)',
      'enduva_api INSERT overall_analyses(status, user_id)',
      'enduva_api INSERT planned_sessions(completed_activity_id, completed_workout_id, completion_source, date, id, kind, notes, original_date, plan_id, routine_id, sort_order, sport, status, targets, title, user_id)',
      'enduva_api INSERT privacy_zones(center_lat, center_lng, label, radius_m, user_id)',
      'enduva_api INSERT profiles(avatar_path, birth_date, display_name, goals, height_cm, locale, onboarding_completed_at, sex, time_zone, user_id)',
      'enduva_api INSERT recipes(id, ingredients, name, servings, total_grams, user_id)',
      'enduva_api INSERT routine_folders(id, name, sort_order, user_id)',
      'enduva_api INSERT routines(exercises, folder_id, id, name, notes, sort_order, user_id)',
      'enduva_api INSERT sync_mutations(base_version, entity, entity_id, mutation_id, op, reason, result_version, status, user_id)',
      'enduva_api INSERT training_load_recompute(from_date, requested_at, user_id)',
      'enduva_api INSERT training_plans(ai_model, ai_prompt, end_date, focus, goal, id, name, source, start_date, status, user_id)',
      'enduva_api INSERT user_settings(health_sync, notification_prefs, theme, user_id, week_start)',
      'enduva_api INSERT user_thresholds(css_mps, hr_max, hr_rest, lthr, source, threshold_speed_mps, user_id, valid_from)',
      'enduva_api INSERT vo2max_estimates(activity_id, activity_version, computed_at, method, user_id, value)',
      'enduva_api INSERT vo2max_readings(external_id, id, measured_at, source, time_zone, user_id, value)',
      'enduva_api INSERT water_entries(amount_ml, date, id, user_id)',
      'enduva_api INSERT workout_analyses(requested_at, status, user_id, workout_id)',
      'enduva_api INSERT workout_exercises(exercise_id, id, notes, sort_order, superset_group, user_id, workout_id)',
      'enduva_api INSERT workout_load(computed_at, intensity_factor, load_value, local_date, method, user_id, workout_id, workout_version)',
      'enduva_api INSERT workout_sets(completed_at, distance_m, duration_s, id, kind, reps, rir, rpe, sort_order, user_id, weight_kg, workout_exercise_id)',
      'enduva_api INSERT workouts(avg_heart_rate, ended_at, energy_kcal, healthkit_save_owner, healthkit_status, healthkit_workout_uuid, id, max_heart_rate, notes, recording_mode, routine_id, rpe, source, started_at, time_zone, title, user_id)',
      'enduva_api SELECT account_deletions(*)',
      'enduva_api SELECT account_suspensions(*)',
      'enduva_api SELECT activities(*)',
      'enduva_api SELECT activity_analyses(*)',
      'enduva_api SELECT activity_best_efforts(*)',
      'enduva_api SELECT activity_imports(*)',
      'enduva_api SELECT activity_load(*)',
      'enduva_api SELECT activity_shares(*)',
      'enduva_api SELECT activity_streams(*)',
      'enduva_api SELECT ai_recognitions(*)',
      'enduva_api SELECT ai_usage(*)',
      'enduva_api SELECT apple_tokens(*)',
      'enduva_api SELECT auth_cutoff(*)',
      'enduva_api SELECT bls_foods(*)',
      'enduva_api SELECT bls_nutrients(*)',
      'enduva_api SELECT bls_servings(*)',
      'enduva_api SELECT bls_translations(*)',
      'enduva_api SELECT body_metrics(*)',
      'enduva_api SELECT coach_changes(*)',
      'enduva_api SELECT coach_messages(*)',
      'enduva_api SELECT consents(*)',
      'enduva_api SELECT custom_foods(*)',
      'enduva_api SELECT daily_active_energy(*)',
      'enduva_api SELECT daily_training_load(*)',
      'enduva_api SELECT data_exports(*)',
      'enduva_api SELECT device_links(*)',
      'enduva_api SELECT device_session_secrets(device_id, end_requested_at)',
      'enduva_api SELECT devices(*)',
      'enduva_api SELECT diary_entries(*)',
      'enduva_api SELECT dishes(*)',
      'enduva_api SELECT ended_sessions(*)',
      'enduva_api SELECT entitlements(*)',
      'enduva_api SELECT exercise_translations(*)',
      'enduva_api SELECT exercises(*)',
      'enduva_api SELECT favourite_foods(*)',
      'enduva_api SELECT hevy_connections(*)',
      'enduva_api SELECT hevy_exercises(*)',
      'enduva_api SELECT hevy_routines(*)',
      'enduva_api SELECT medication_periods(*)',
      'enduva_api SELECT nutrition_goals(*)',
      'enduva_api SELECT off_nutrients(*)',
      'enduva_api SELECT off_products(*)',
      'enduva_api SELECT off_servings(*)',
      'enduva_api SELECT off_translations(*)',
      'enduva_api SELECT overall_analyses(*)',
      'enduva_api SELECT planned_sessions(*)',
      'enduva_api SELECT privacy_log_binding(*)',
      'enduva_api SELECT privacy_zones(*)',
      'enduva_api SELECT profiles(*)',
      'enduva_api SELECT recipes(*)',
      'enduva_api SELECT routine_folders(*)',
      'enduva_api SELECT routines(*)',
      'enduva_api SELECT sync_entities(*)',
      'enduva_api SELECT sync_mutations(*)',
      'enduva_api SELECT sync_state(*)',
      'enduva_api SELECT training_load_recompute(*)',
      'enduva_api SELECT training_plans(*)',
      'enduva_api SELECT user_settings(*)',
      'enduva_api SELECT user_thresholds(*)',
      'enduva_api SELECT vo2max_estimates(*)',
      'enduva_api SELECT vo2max_readings(*)',
      'enduva_api SELECT water_entries(*)',
      'enduva_api SELECT workout_analyses(*)',
      'enduva_api SELECT workout_exercises(*)',
      'enduva_api SELECT workout_load(*)',
      'enduva_api SELECT workout_sets(*)',
      'enduva_api SELECT workouts(*)',
      'enduva_api UPDATE activities(avg_cadence, avg_heart_rate, avg_speed_mps, deleted_at, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title)',
      'enduva_api UPDATE activity_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_api UPDATE activity_best_efforts(sport)',
      'enduva_api UPDATE activity_imports(error, status)',
      'enduva_api UPDATE activity_load(activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, stream_revision, thresholds_version)',
      'enduva_api UPDATE activity_shares(include_heart_rate, include_route)',
      'enduva_api UPDATE activity_streams(best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits)',
      'enduva_api UPDATE ai_recognitions(answers, claimed_at, completed_at, error, requested_at, status)',
      'enduva_api UPDATE apple_tokens(refresh_token_ciphertext)',
      'enduva_api UPDATE body_metrics(deleted_at, external_id, kind, measured_at, source, time_zone, value)',
      'enduva_api UPDATE coach_changes(rows, undone_at)',
      'enduva_api UPDATE consents(revoked_at, revoked_source)',
      'enduva_api UPDATE custom_foods(basis, brand, deleted_at, name, nutrients, origin, servings)',
      'enduva_api UPDATE daily_active_energy(kcal, resting_kcal)',
      'enduva_api UPDATE device_session_secrets(end_requested_at)',
      'enduva_api UPDATE devices(last_seen_at, name, revoked_at)',
      'enduva_api UPDATE diary_entries(amount, amount_unit, date, deleted_at, dish_fraction, dish_id, food_ref, food_source, meal, name, nutrients, serving_count, serving_unit, source)',
      'enduva_api UPDATE dishes(cooked_on, deleted_at, finished, ingredients, name, recipe_id, servings, total_grams)',
      'enduva_api UPDATE exercise_translations(aliases, instructions, name)',
      'enduva_api UPDATE exercises(equipment, force, mechanic, primary_muscles, secondary_muscles, type)',
      'enduva_api UPDATE favourite_foods(deleted_at, food_ref, food_source, name)',
      'enduva_api UPDATE hevy_connections(api_key_ciphertext, sync_error, webhook_token_hash)',
      'enduva_api UPDATE hevy_exercises(exercise_id)',
      'enduva_api UPDATE hevy_routines(hevy_updated_at, routine_id, routine_version)',
      'enduva_api UPDATE medication_periods(custom_substance, dose_amount, dose_unit, effect, effect_value, end_date, frequency, start_date, substance)',
      'enduva_api UPDATE nutrition_goals(active_energy_share, active_energy_window_days, activity_level, activity_source, fat_share, goal, pace_kg_per_week, protein_g_per_kg)',
      'enduva_api UPDATE planned_sessions(completed_activity_id, completed_workout_id, completion_source, date, kind, notes, original_date, routine_id, sort_order, sport, status, targets, title)',
      'enduva_api UPDATE privacy_zones(center_lat, center_lng, label, radius_m)',
      'enduva_api UPDATE profiles(avatar_path, birth_date, display_name, food_search, goals, height_cm, locale, locale_set_at, onboarding_completed_at, sex, time_zone)',
      'enduva_api UPDATE recipes(deleted_at, ingredients, name, servings, total_grams)',
      'enduva_api UPDATE routine_folders(deleted_at, name, sort_order)',
      'enduva_api UPDATE routines(deleted_at, exercises, folder_id, name, notes, sort_order)',
      'enduva_api UPDATE training_load_recompute(from_date, requested_at)',
      'enduva_api UPDATE training_plans(end_date, focus, goal, name, start_date, status)',
      'enduva_api UPDATE user_settings(health_sync, notification_prefs, theme, week_start)',
      'enduva_api UPDATE user_thresholds(css_mps, hr_max, hr_rest, lthr, threshold_speed_mps)',
      'enduva_api UPDATE vo2max_estimates(activity_version, computed_at, method, value)',
      'enduva_api UPDATE vo2max_readings(deleted_at, external_id, measured_at, source, time_zone, value)',
      'enduva_api UPDATE water_entries(amount_ml, date, deleted_at)',
      'enduva_api UPDATE workout_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_api UPDATE workout_exercises(deleted_at, exercise_id, notes, sort_order, superset_group, workout_id)',
      'enduva_api UPDATE workout_load(computed_at, intensity_factor, load_value, local_date, method, workout_version)',
      'enduva_api UPDATE workout_sets(completed_at, deleted_at, distance_m, duration_s, kind, reps, rir, rpe, sort_order, weight_kg, workout_exercise_id)',
      'enduva_api UPDATE workouts(avg_heart_rate, deleted_at, ended_at, energy_kcal, healthkit_save_owner, healthkit_status, healthkit_workout_uuid, max_heart_rate, notes, recording_mode, routine_id, rpe, source, started_at, time_zone, title)',
      'enduva_worker DELETE activities(*)',
      'enduva_worker DELETE activity_analyses(*)',
      'enduva_worker DELETE activity_best_efforts(*)',
      'enduva_worker DELETE activity_imports(*)',
      'enduva_worker DELETE body_metrics(*)',
      'enduva_worker DELETE custom_foods(*)',
      'enduva_worker DELETE device_session_secrets(*)',
      'enduva_worker DELETE diary_entries(*)',
      'enduva_worker DELETE dishes(*)',
      'enduva_worker DELETE favourite_foods(*)',
      'enduva_worker DELETE overall_analyses(*)',
      'enduva_worker DELETE profiles(*)',
      'enduva_worker DELETE recipes(*)',
      'enduva_worker DELETE routine_folders(*)',
      'enduva_worker DELETE routines(*)',
      'enduva_worker DELETE sync_mutations(*)',
      'enduva_worker DELETE training_load_recompute(*)',
      'enduva_worker DELETE vo2max_estimates(*)',
      'enduva_worker DELETE vo2max_readings(*)',
      'enduva_worker DELETE water_entries(*)',
      'enduva_worker DELETE workout_analyses(*)',
      'enduva_worker DELETE workout_exercises(*)',
      'enduva_worker DELETE workout_load_backfill(*)',
      'enduva_worker DELETE workout_sets(*)',
      'enduva_worker DELETE workouts(*)',
      'enduva_worker INSERT account_deletions(user_id)',
      'enduva_worker INSERT account_suspensions(user_id)',
      'enduva_worker INSERT activities(avg_cadence, avg_heart_rate, avg_speed_mps, description, device, distance_m, duration_s, elevation_gain_m, energy_kcal, external_id, id, laps, max_heart_rate, max_speed_mps, moving_time_s, private_notes, rpe, source, sport, started_at, sub_type, time_zone, title, user_id)',
      'enduva_worker INSERT activity_analyses(activity_id, requested_at, status, user_id)',
      'enduva_worker INSERT activity_best_efforts(activity_id, distance_m, elapsed_s, sport, user_id)',
      'enduva_worker INSERT activity_load(activity_id, activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, stream_revision, thresholds_version, user_id)',
      'enduva_worker INSERT activity_streams(activity_id, best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits, user_id)',
      'enduva_worker INSERT ai_usage(feature, input_tokens, model_id, output_tokens, prompt, user_id)',
      'enduva_worker INSERT daily_training_load(atl, ctl, date, load, tsb, user_id)',
      'enduva_worker INSERT ended_sessions(session_id, user_id)',
      'enduva_worker INSERT entitlements(external_id, source, tier, user_id, valid_from, valid_until)',
      'enduva_worker INSERT exercise_translations(exercise_id, locale, name)',
      'enduva_worker INSERT exercises(equipment, owner_user_id, primary_muscles, secondary_muscles, type)',
      'enduva_worker INSERT hevy_exercises(exercise_id, template_id, user_id)',
      'enduva_worker INSERT hevy_workouts(hevy_updated_at, hevy_workout_id, user_id, workout_id)',
      'enduva_worker INSERT privacy_log_binding(log_instance)',
      'enduva_worker INSERT sync_mutations(base_version, entity, entity_id, mutation_id, op, reason, result_version, status, user_id)',
      'enduva_worker INSERT training_load_recompute(from_date, requested_at, user_id)',
      'enduva_worker INSERT user_thresholds(css_mps, hr_max, hr_rest, lthr, source, threshold_speed_mps, user_id, valid_from)',
      'enduva_worker INSERT vo2max_estimates(activity_id, activity_version, computed_at, method, user_id, value)',
      'enduva_worker INSERT workout_analyses(requested_at, status, user_id, workout_id)',
      'enduva_worker INSERT workout_exercises(exercise_id, id, notes, sort_order, superset_group, user_id, workout_id)',
      'enduva_worker INSERT workout_load(computed_at, intensity_factor, load_value, local_date, method, user_id, workout_id, workout_version)',
      'enduva_worker INSERT workout_sets(completed_at, distance_m, duration_s, id, kind, reps, rpe, sort_order, user_id, weight_kg, workout_exercise_id)',
      'enduva_worker INSERT workouts(ended_at, healthkit_save_owner, id, notes, recording_mode, source, started_at, time_zone, title, user_id)',
      'enduva_worker SELECT account_deletions(*)',
      'enduva_worker SELECT account_suspensions(*)',
      'enduva_worker SELECT activities(*)',
      'enduva_worker SELECT activity_analyses(*)',
      'enduva_worker SELECT activity_best_efforts(*)',
      'enduva_worker SELECT activity_imports(*)',
      'enduva_worker SELECT activity_load(*)',
      'enduva_worker SELECT activity_shares(*)',
      'enduva_worker SELECT activity_streams(*)',
      'enduva_worker SELECT ai_recognitions(*)',
      'enduva_worker SELECT ai_usage(*)',
      'enduva_worker SELECT apple_tokens(*)',
      'enduva_worker SELECT bls_nutrients(*)',
      'enduva_worker SELECT bls_translations(*)',
      'enduva_worker SELECT body_metrics(*)',
      'enduva_worker SELECT coach_changes(*)',
      'enduva_worker SELECT coach_messages(*)',
      'enduva_worker SELECT consents(*)',
      'enduva_worker SELECT custom_foods(*)',
      'enduva_worker SELECT daily_active_energy(*)',
      'enduva_worker SELECT daily_training_load(*)',
      'enduva_worker SELECT data_exports(*)',
      'enduva_worker SELECT device_session_secrets(*)',
      'enduva_worker SELECT devices(*)',
      'enduva_worker SELECT diary_entries(*)',
      'enduva_worker SELECT dishes(*)',
      'enduva_worker SELECT ended_sessions(*)',
      'enduva_worker SELECT entitlements(*)',
      'enduva_worker SELECT exercise_translations(*)',
      'enduva_worker SELECT exercises(*)',
      'enduva_worker SELECT favourite_foods(*)',
      'enduva_worker SELECT health_data_purges(*)',
      'enduva_worker SELECT hevy_connections(*)',
      'enduva_worker SELECT hevy_exercises(*)',
      'enduva_worker SELECT hevy_routines(*)',
      'enduva_worker SELECT hevy_workouts(*)',
      'enduva_worker SELECT medication_periods(*)',
      'enduva_worker SELECT nutrition_goals(*)',
      'enduva_worker SELECT off_nutrients(*)',
      'enduva_worker SELECT off_products(*)',
      'enduva_worker SELECT off_translations(*)',
      'enduva_worker SELECT overall_analyses(*)',
      'enduva_worker SELECT planned_sessions(*)',
      'enduva_worker SELECT privacy_log_binding(*)',
      'enduva_worker SELECT privacy_zones(*)',
      'enduva_worker SELECT profiles(*)',
      'enduva_worker SELECT recipes(*)',
      'enduva_worker SELECT routine_folders(*)',
      'enduva_worker SELECT routines(*)',
      'enduva_worker SELECT sync_mutations(*)',
      'enduva_worker SELECT sync_state(*)',
      'enduva_worker SELECT training_load_recompute(*)',
      'enduva_worker SELECT training_plans(*)',
      'enduva_worker SELECT user_settings(*)',
      'enduva_worker SELECT user_thresholds(*)',
      'enduva_worker SELECT vo2max_estimates(*)',
      'enduva_worker SELECT vo2max_readings(*)',
      'enduva_worker SELECT water_entries(*)',
      'enduva_worker SELECT workout_analyses(*)',
      'enduva_worker SELECT workout_exercises(*)',
      'enduva_worker SELECT workout_load(*)',
      'enduva_worker SELECT workout_load_backfill(*)',
      'enduva_worker SELECT workout_sets(*)',
      'enduva_worker SELECT workouts(*)',
      'enduva_worker UPDATE account_deletions(completed_at)',
      'enduva_worker UPDATE activities(deleted_at)',
      'enduva_worker UPDATE activity_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_worker UPDATE activity_imports(activity_id, duplicate, error, format, status)',
      'enduva_worker UPDATE activity_load(activity_version, computed_at, intensity_factor, is_estimate, load_value, local_date, method, stream_revision, thresholds_version)',
      'enduva_worker UPDATE activity_streams(best_efforts, channels, duration_s, preview, revision, route_polyline, sample_count, splits)',
      'enduva_worker UPDATE ai_recognitions(claimed_at, completed_at, dishes, error, estimate, items, locale, model_id, prompt, questions, refined_dishes, refined_items, status)',
      'enduva_worker UPDATE consents(revoked_at)',
      'enduva_worker UPDATE daily_training_load(atl, ctl, load, tsb)',
      'enduva_worker UPDATE data_exports(completed_at, expires_at, status)',
      'enduva_worker UPDATE device_session_secrets(end_requested_at, refresh_token_ciphertext)',
      'enduva_worker UPDATE devices(last_seen_at, revoked_at)',
      'enduva_worker UPDATE entitlements(tier, valid_from, valid_until)',
      'enduva_worker UPDATE health_data_purges(objects_removed_at)',
      'enduva_worker UPDATE hevy_connections(events_since, imported_at, sync_error, synced_at)',
      'enduva_worker UPDATE hevy_exercises(exercise_id)',
      'enduva_worker UPDATE hevy_workouts(hevy_updated_at, workout_id)',
      'enduva_worker UPDATE overall_analyses(completed_at, input_summary, locale, model_id, output, prompt, status)',
      'enduva_worker UPDATE planned_sessions(completed_activity_id, completed_workout_id, completion_source, status)',
      'enduva_worker UPDATE profiles(avatar_path, birth_date, display_name, goals, height_cm, locale, locale_set_at, onboarding_completed_at, sex, time_zone)',
      'enduva_worker UPDATE sync_state(purged_seq)',
      'enduva_worker UPDATE training_load_recompute(from_date, requested_at)',
      'enduva_worker UPDATE user_settings(health_sync, notification_prefs, theme, week_start)',
      'enduva_worker UPDATE user_thresholds(css_mps, hr_max, hr_rest, lthr, threshold_speed_mps)',
      'enduva_worker UPDATE vo2max_estimates(activity_version, computed_at, method, value)',
      'enduva_worker UPDATE workout_analyses(completed_at, locale, model_id, prompt, requested_at, status, text)',
      'enduva_worker UPDATE workout_exercises(deleted_at)',
      'enduva_worker UPDATE workout_load(computed_at, intensity_factor, load_value, local_date, method, workout_version)',
      'enduva_worker UPDATE workout_sets(deleted_at)',
      'enduva_worker UPDATE workouts(deleted_at, ended_at, notes, started_at, title)',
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

  it('delete nothing but whole accounts (the worker, through profiles), stream best efforts, expired tombstones, expired imports, expired sync log rows, threshold overrides, privacy zones, revoked shares, custom exercises, Hevy connections, nutrition goals, medication periods, training plans and planned sessions, Watch link codes and ended Watch session secrets, done load recomputes and workout-load backfills, stale VO2max estimates, activity and workout analyses, failed or dropped overall analyses, and the coach chat history', async () => {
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
      // A stream write replacing its activity's best efforts, as the writing role (activity_best_efforts_security).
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

  it('end the Auth session of a device once it is revoked, and only then', async () => {
    const rows = await query(
      sql`select tgrelid::regclass::text as table, tgenabled as enabled, pg_get_triggerdef(oid) as definition
          from pg_trigger where tgfoid = 'app.end_revoked_device_session()'::regprocedure`,
    );
    expect(rows).toEqual([
      {
        table: 'app.devices',
        enabled: 'O',
        definition:
          'CREATE TRIGGER end_revoked_device_session AFTER UPDATE OF revoked_at ON app.devices FOR EACH ROW WHEN (((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL))) EXECUTE FUNCTION app.end_revoked_device_session()',
      },
    ]);
  });
});

// The worker's job queue (supabase/migrations/…_job_queue.sql): pg-boss's schema, owned by the migration role.
describe('schema pgboss', () => {
  it('is reachable by enduva_worker only: not by the API, the logins, PUBLIC or a Data API role', async () => {
    const roles = ['enduva_worker', 'enduva_api', 'enduva_api_login', 'enduva_worker_login', ...DATA_API_ROLES];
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
