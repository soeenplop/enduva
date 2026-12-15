-- Local seed, run by `supabase db reset` after the migrations. LOCAL ONLY: never applied to a hosted project.
-- Everything here is synthetic. Passwords are well-known development values, like the CLI's own `postgres`.

-- Login passwords for the API and worker roles (hosted environments set theirs out of band, task 0.12b).
alter role enduva_api_login password 'enduva-local-api';
alter role enduva_worker_login password 'enduva-local-worker';

-- Synthetic users who sign in with email + password:
--   athlete.a@example.com / enduva-local-a   full account
--   athlete.b@example.com / enduva-local-b   full account
--   athlete.c@example.com / enduva-local-c   signed up, no profile yet (the API creates it on the first request)
--   athlete.d@example.com / enduva-local-d   profile only, no settings yet
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
)
values
  (
    '00000000-0000-0000-0000-000000000000', '0000000a-0000-4000-8000-00000000000a', 'authenticated', 'authenticated',
    'athlete.a@example.com', extensions.crypt('enduva-local-a', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000b-0000-4000-8000-00000000000b', 'authenticated', 'authenticated',
    'athlete.b@example.com', extensions.crypt('enduva-local-b', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000c-0000-4000-8000-00000000000c', 'authenticated', 'authenticated',
    'athlete.c@example.com', extensions.crypt('enduva-local-c', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000d-0000-4000-8000-00000000000d', 'authenticated', 'authenticated',
    'athlete.d@example.com', extensions.crypt('enduva-local-d', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  );

insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), id, id::text, 'email',
  jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), now(), now(), now()
from auth.users
where email like 'athlete._@example.com';

-- B also signs in with Apple (task 0.14): app.apple_subject() returns this `sub` for B and null for A.
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (gen_random_uuid(), '0000000b-0000-4000-8000-00000000000b', '000123.seed-apple-b.0001', 'apple',
  '{"sub": "000123.seed-apple-b.0001", "email": "athlete.b@example.com", "email_verified": true}', now(), now(), now());

-- A and B have rows in every account table, so the cross-tenant suite has something to (not) find. C and D are the
-- suite's fixtures for creating a profile and settings.
insert into app.profiles (user_id, display_name, locale, time_zone)
values
  ('0000000a-0000-4000-8000-00000000000a', 'Athlete A', 'de', 'Europe/Berlin'),
  ('0000000b-0000-4000-8000-00000000000b', 'Athlete B', 'en', 'Europe/London'),
  ('0000000d-0000-4000-8000-00000000000d', 'Athlete D', 'en', 'Europe/Vienna');

insert into app.user_settings (user_id, theme, week_start)
values
  ('0000000a-0000-4000-8000-00000000000a', 'dark', 1),
  ('0000000b-0000-4000-8000-00000000000b', 'light', 7);

insert into app.nutrition_goals (user_id, goal, pace_kg_per_week, activity_source, activity_level)
values
  ('0000000a-0000-4000-8000-00000000000a', 'lose', 0.5, 'measure', 'moderate'),
  ('0000000b-0000-4000-8000-00000000000b', 'maintain', 0, 'estimate', 'light');

insert into app.daily_active_energy (user_id, day, kcal)
values
  ('0000000a-0000-4000-8000-00000000000a', current_date, 420),
  ('0000000b-0000-4000-8000-00000000000b', current_date, 380);

insert into app.medication_periods (user_id, substance, start_date, dose_amount, dose_unit, frequency, effect,
  effect_value)
values
  ('0000000a-0000-4000-8000-00000000000a', 'semaglutide', '2026-11-01', 0.25, 'mg', 'weekly', 'fixed', -200),
  ('0000000b-0000-4000-8000-00000000000b', 'tirzepatide', '2026-11-15', 2.5, 'mg', 'weekly', 'none', null);

-- Training plans (task 4.1): one plan with one planned run each.
insert into app.training_plans (id, user_id, name, focus, source, start_date, end_date)
values
  ('0000000a-0000-4000-8000-0000000000d1', '0000000a-0000-4000-8000-00000000000a', 'Seed plan A', 'endurance', 'manual',
    '2026-11-01', '2026-11-28'),
  ('0000000b-0000-4000-8000-0000000000d1', '0000000b-0000-4000-8000-00000000000b', 'Seed plan B', 'hybrid', 'manual',
    '2026-11-01', '2026-11-28');
insert into app.planned_sessions (id, user_id, plan_id, date, kind, sport, targets)
values
  ('0000000a-0000-4000-8000-0000000000d2', '0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000d1',
    '2026-11-03', 'endurance', 'run', '{"durationS": 2700}'),
  ('0000000b-0000-4000-8000-0000000000d2', '0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000d1',
    '2026-11-03', 'endurance', 'run', '{"durationS": 2700}');

insert into app.entitlements (user_id, tier, source)
values
  ('0000000a-0000-4000-8000-00000000000a', 'free', 'manual'),
  ('0000000b-0000-4000-8000-00000000000b', 'premium', 'manual');

insert into app.consents (user_id, purpose, consent_version, granted_source)
values
  ('0000000a-0000-4000-8000-00000000000a', 'health_data', '2026-11', 'web'),
  ('0000000b-0000-4000-8000-00000000000b', 'health_data', '2026-11', 'web'),
  ('0000000b-0000-4000-8000-00000000000b', 'ai_nutrition', '2026-11', 'ios');

insert into app.devices (user_id, kind, name, auth_session_id)
values
  ('0000000a-0000-4000-8000-00000000000a', 'iphone', 'iPhone A', '0000000a-0000-4000-8000-0000000000a1'),
  ('0000000b-0000-4000-8000-00000000000b', 'watch', 'Watch B', '0000000b-0000-4000-8000-0000000000b1');

-- Sessions the API ended itself (ADR-0010): not sessions the seeded users sign in with.
insert into app.ended_sessions (session_id, user_id)
values
  ('0000000a-0000-4000-8000-0000000000e1', '0000000a-0000-4000-8000-00000000000a'),
  ('0000000b-0000-4000-8000-0000000000e1', '0000000b-0000-4000-8000-00000000000b');

-- Watch link codes (ADR-0005): hashes of codes that were never issued, so no code redeems them.
insert into app.device_links (user_id, auth_session_id, code_hash)
values
  ('0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000a1', repeat('a', 64)),
  ('0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000b2', repeat('b', 64));

insert into app.data_exports (user_id, status, completed_at, expires_at)
values
  ('0000000a-0000-4000-8000-00000000000a', 'expired', now(), now()),
  ('0000000b-0000-4000-8000-00000000000b', 'failed', now(), null);

-- Placeholder ciphertexts (task 0.14): never decrypted in tests that read the seed.
insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
values
  ('0000000a-0000-4000-8000-00000000000a', 'de.enduva.app', 'seed-a'),
  ('0000000b-0000-4000-8000-00000000000b', 'de.enduva.web', 'seed-b');

-- Sync bookkeeping (task 1.0a): a feed position and one logged mutation each (an unknown entity, so the log needs
-- no registered key). Within the retention window, so the worker's purge may not delete them.
insert into app.sync_state (user_id, last_seq)
values
  ('0000000a-0000-4000-8000-00000000000a', 1),
  ('0000000b-0000-4000-8000-00000000000b', 1);

insert into app.sync_mutations (user_id, mutation_id, entity_id, op, status, reason)
values
  ('0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000a2',
    '0000000a-0000-4000-8000-0000000000a3', 'upsert', 'rejected', 'unknown_entity'),
  ('0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000b2',
    '0000000b-0000-4000-8000-0000000000b3', 'upsert', 'rejected', 'unknown_entity');

-- File imports (task 1.4a): one failed import each, recent, so no worker cleanup matches it.
insert into app.activity_imports (user_id, status, time_zone, error)
values
  ('0000000a-0000-4000-8000-00000000000a', 'failed', 'Europe/Berlin', 'invalid_file'),
  ('0000000b-0000-4000-8000-00000000000b', 'failed', 'Europe/Berlin', 'invalid_file');

-- Activities (task 1.1): two each, the first with a stream row, the second without (the cross-tenant suite inserts
-- one). The stream's one best effort gives each user one app.activity_best_efforts row (#525). Synced rows are written as their own user, as the stamp trigger requires, and take a feed position.
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.activities (id, user_id, sport, started_at, time_zone, duration_s, distance_m, source, title)
values
  ('0000000a-0000-4000-8000-0000000000a4', '0000000a-0000-4000-8000-00000000000a', 'run', '2026-11-01T07:00:00Z',
    'Europe/Berlin', 1800, 5000, 'manual', 'Seed run A'),
  ('0000000a-0000-4000-8000-0000000000a5', '0000000a-0000-4000-8000-00000000000a', 'ride', '2026-11-02T07:00:00Z',
    'Europe/Berlin', 3600, 30000, 'manual', null);
insert into app.activity_streams (activity_id, user_id, sample_count, duration_s, channels, preview, best_efforts)
values ('0000000a-0000-4000-8000-0000000000a4', '0000000a-0000-4000-8000-00000000000a', 2, 1, '{heartRate}',
  '{"heartRate":{"time":[0,1],"values":[100,101]}}',
  '[{"distanceM":1000,"elapsedS":330,"startS":0,"endS":330}]');

select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.activities (id, user_id, sport, started_at, time_zone, duration_s, distance_m, source, title)
values
  ('0000000b-0000-4000-8000-0000000000b4', '0000000b-0000-4000-8000-00000000000b', 'run', '2026-11-01T08:00:00Z',
    'Europe/Berlin', 1500, 4000, 'manual', 'Seed run B'),
  ('0000000b-0000-4000-8000-0000000000b5', '0000000b-0000-4000-8000-00000000000b', 'swim_pool', '2026-11-03T08:00:00Z',
    'Europe/Berlin', 2400, 2000, 'manual', null);
insert into app.activity_streams (activity_id, user_id, sample_count, duration_s, channels, preview, best_efforts)
values ('0000000b-0000-4000-8000-0000000000b4', '0000000b-0000-4000-8000-00000000000b', 2, 1, '{heartRate}',
  '{"heartRate":{"time":[0,1],"values":[120,121]}}',
  '[{"distanceM":1000,"elapsedS":330,"startS":0,"endS":330}]');

-- Training load (task 1.12b): a user override and an estimate each, and the load of the activity with a stream.
insert into app.user_thresholds (user_id, source, valid_from, lthr, hr_max)
values
  ('0000000a-0000-4000-8000-00000000000a', 'user', '2026-01-01', 165, null),
  ('0000000a-0000-4000-8000-00000000000a', 'auto', '2026-01-01', null, 190),
  ('0000000b-0000-4000-8000-00000000000b', 'user', '2026-01-01', 170, null),
  ('0000000b-0000-4000-8000-00000000000b', 'auto', '2026-01-01', null, 195);
insert into app.activity_load (activity_id, user_id, load_value, method, intensity_factor, is_estimate,
                               activity_version, thresholds_version)
values
  ('0000000a-0000-4000-8000-0000000000a4', '0000000a-0000-4000-8000-00000000000a', 40, 'hrtss', 0.8, false, 1, '[]'),
  ('0000000b-0000-4000-8000-0000000000b4', '0000000b-0000-4000-8000-00000000000b', 35, 'hrtss', 0.75, false, 1, '[]');
insert into app.daily_training_load (user_id, date, load, ctl, atl, tsb)
values
  ('0000000a-0000-4000-8000-00000000000a', '2026-01-01', 40, 1, 5, 0),
  ('0000000b-0000-4000-8000-00000000000b', '2026-01-01', 35, 1, 4, 0);
insert into app.training_load_recompute (user_id, from_date)
values
  ('0000000a-0000-4000-8000-00000000000a', '2026-01-01'),
  ('0000000b-0000-4000-8000-00000000000b', '2026-01-01');

-- Privacy zones and public shares (task 1.10a): one zone and one share each (the second activity stays unshared).
insert into app.privacy_zones (user_id, label, center_lat, center_lng, radius_m)
values
  ('0000000a-0000-4000-8000-00000000000a', 'Home A', 52.52, 13.4, 300),
  ('0000000b-0000-4000-8000-00000000000b', 'Home B', 51.5074, -0.1278, 300);
insert into app.activity_shares (activity_id, user_id, token, include_route, include_heart_rate)
values
  ('0000000a-0000-4000-8000-0000000000a4', '0000000a-0000-4000-8000-00000000000a',
    'seed_share_token_user_a_0000000000000000001', false, false),
  ('0000000b-0000-4000-8000-0000000000b4', '0000000b-0000-4000-8000-00000000000b',
    'seed_share_token_user_b_0000000000000000002', false, false);

-- VO2max (task 1.13): an Apple Health reading (synced, written as its own user) and the estimate of the first run each.
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.vo2max_readings (id, user_id, measured_at, time_zone, value, source, external_id)
values ('0000000a-0000-4000-8000-0000000000a6', '0000000a-0000-4000-8000-00000000000a', '2026-11-01T09:00:00Z',
  'Europe/Berlin', 48.5, 'apple_health', 'SEED-VO2MAX-A');
select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.vo2max_readings (id, user_id, measured_at, time_zone, value, source, external_id)
values ('0000000b-0000-4000-8000-0000000000b6', '0000000b-0000-4000-8000-00000000000b', '2026-11-01T09:00:00Z',
  'Europe/Berlin', 44.0, 'apple_health', 'SEED-VO2MAX-B');
insert into app.vo2max_estimates (activity_id, user_id, value, method, activity_version)
values
  ('0000000a-0000-4000-8000-0000000000a4', '0000000a-0000-4000-8000-00000000000a', 47.2, 'acsm_hrr', 1),
  ('0000000b-0000-4000-8000-0000000000b4', '0000000b-0000-4000-8000-00000000000b', 43.1, 'acsm_hrr', 1);

-- Body metrics (task 3.3b): a HealthKit weight and a manual waist measurement each (synced, written as their own user).
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source, external_id)
values
  ('0000000a-0000-4000-8000-000000000a01', '0000000a-0000-4000-8000-00000000000a', 'weight', 72.4,
    '2026-11-01T06:30:00Z', 'Europe/Berlin', 'healthkit', 'SEED-WEIGHT-A'),
  ('0000000a-0000-4000-8000-000000000a02', '0000000a-0000-4000-8000-00000000000a', 'waist', 81,
    '2026-11-01T06:35:00Z', 'Europe/Berlin', 'manual', null);
select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source, external_id)
values
  ('0000000b-0000-4000-8000-000000000b01', '0000000b-0000-4000-8000-00000000000b', 'weight', 85.0,
    '2026-11-01T06:30:00Z', 'Europe/London', 'healthkit', 'SEED-WEIGHT-B'),
  ('0000000b-0000-4000-8000-000000000b02', '0000000b-0000-4000-8000-00000000000b', 'waist', 92,
    '2026-11-01T06:35:00Z', 'Europe/London', 'manual', null);

-- Exercise library (task 2.1): one private custom exercise each, next to the seeded global library.
insert into app.exercises (id, owner_user_id, type, equipment, primary_muscles)
values
  ('0000000a-0000-4000-8000-0000000000a7', '0000000a-0000-4000-8000-00000000000a', 'weight_reps', 'barbell', '{quadriceps}'),
  ('0000000b-0000-4000-8000-0000000000b7', '0000000b-0000-4000-8000-00000000000b', 'weight_reps', 'dumbbell', '{chest}');
insert into app.exercise_translations (exercise_id, locale, name)
values
  ('0000000a-0000-4000-8000-0000000000a7', 'de', 'Seed-Übung A'),
  ('0000000b-0000-4000-8000-0000000000b7', 'en', 'Seed exercise B');


-- Strength (task 2.2): a folder with a routine and a finished workout with one exercise and set each (synced, written
-- as their own user).
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.routine_folders (id, user_id, name) values ('0000000a-0000-4000-8000-0000000000a8', '0000000a-0000-4000-8000-00000000000a', 'Seed folder A');
insert into app.routines (id, user_id, folder_id, name, exercises)
values ('0000000a-0000-4000-8000-0000000000a9', '0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000a8', 'Seed routine A',
  '[{"exerciseId":"0000000a-0000-4000-8000-0000000000a7","supersetGroup":null,"restS":120,"notes":null,"sets":[{"kind":"normal","reps":5,"repsMax":null,"weightKg":60,"durationS":null,"distanceM":null,"rpe":null}]}]');
insert into app.workouts (id, user_id, routine_id, title, started_at, ended_at, time_zone, source, recording_mode,
  healthkit_save_owner)
values ('0000000a-0000-4000-8000-0000000000aa', '0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000a9', 'Seed workout A', '2026-11-02T17:00:00Z',
  '2026-11-02T18:00:00Z', 'Europe/Berlin', 'web', 'none', 'none');
insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
values ('0000000a-0000-4000-8000-0000000000ab', '0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000aa', '0000000a-0000-4000-8000-0000000000a7', 0);
insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, completed_at)
values ('0000000a-0000-4000-8000-0000000000ac', '0000000a-0000-4000-8000-00000000000a', '0000000a-0000-4000-8000-0000000000ab', 0, 'normal', 60, 5, '2026-11-02T17:10:00Z');
select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.routine_folders (id, user_id, name) values ('0000000b-0000-4000-8000-0000000000b8', '0000000b-0000-4000-8000-00000000000b', 'Seed folder B');
insert into app.routines (id, user_id, folder_id, name, exercises)
values ('0000000b-0000-4000-8000-0000000000b9', '0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000b8', 'Seed routine B',
  '[{"exerciseId":"0000000b-0000-4000-8000-0000000000b7","supersetGroup":null,"restS":120,"notes":null,"sets":[{"kind":"normal","reps":5,"repsMax":null,"weightKg":60,"durationS":null,"distanceM":null,"rpe":null}]}]');
insert into app.workouts (id, user_id, routine_id, title, started_at, ended_at, time_zone, source, recording_mode,
  healthkit_save_owner)
values ('0000000b-0000-4000-8000-0000000000ba', '0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000b9', 'Seed workout B', '2026-11-02T17:00:00Z',
  '2026-11-02T18:00:00Z', 'Europe/Berlin', 'web', 'none', 'none');
insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
values ('0000000b-0000-4000-8000-0000000000bb', '0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000ba', '0000000b-0000-4000-8000-0000000000b7', 0);
insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, completed_at)
values ('0000000b-0000-4000-8000-0000000000bc', '0000000b-0000-4000-8000-00000000000b', '0000000b-0000-4000-8000-0000000000bb', 0, 'normal', 60, 5, '2026-11-02T17:10:00Z');

-- Nutrition diary (task 3.3): a private custom food, an entry logging it, water and a favourite each (synced, written
-- as their own user).
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.custom_foods (id, user_id, name, basis, nutrients, origin)
values ('0000000a-0000-4000-8000-0000000000ad', '0000000a-0000-4000-8000-00000000000a', 'Seed food A', 'g',
  '{"energyKcal":250,"protein":10,"fat":5,"carbohydrate":40,
    "energyKj":null,"saturatedFat":null,"sugar":null,"fibre":null,"salt":null,"water":null,"alcohol":null}', 'manual');
insert into app.diary_entries (id, user_id, date, meal, food_source, food_ref, name, amount, amount_unit, nutrients, source)
values ('0000000a-0000-4000-8000-0000000000ae', '0000000a-0000-4000-8000-00000000000a', '2026-11-02', 'breakfast', 'custom', '0000000a-0000-4000-8000-0000000000ad', 'Seed food A', 200, 'g',
  '{"energyKcal":500,"protein":20,"fat":10,"carbohydrate":80,
    "energyKj":null,"saturatedFat":null,"sugar":null,"fibre":null,"salt":null,"water":null,"alcohol":null}', 'manual');
insert into app.water_entries (id, user_id, date, amount_ml) values ('0000000a-0000-4000-8000-0000000000af', '0000000a-0000-4000-8000-00000000000a', '2026-11-02', 500);
insert into app.favourite_foods (id, user_id, food_source, food_ref, name)
values ('0000000a-0000-4000-8000-0000000000a0', '0000000a-0000-4000-8000-00000000000a', 'custom', '0000000a-0000-4000-8000-0000000000ad', 'Seed food A');
select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.custom_foods (id, user_id, name, basis, nutrients, origin)
values ('0000000b-0000-4000-8000-0000000000bd', '0000000b-0000-4000-8000-00000000000b', 'Seed food B', 'g',
  '{"energyKcal":250,"protein":10,"fat":5,"carbohydrate":40,
    "energyKj":null,"saturatedFat":null,"sugar":null,"fibre":null,"salt":null,"water":null,"alcohol":null}', 'manual');
insert into app.diary_entries (id, user_id, date, meal, food_source, food_ref, name, amount, amount_unit, nutrients, source)
values ('0000000b-0000-4000-8000-0000000000be', '0000000b-0000-4000-8000-00000000000b', '2026-11-02', 'breakfast', 'custom', '0000000b-0000-4000-8000-0000000000bd', 'Seed food B', 200, 'g',
  '{"energyKcal":500,"protein":20,"fat":10,"carbohydrate":80,
    "energyKj":null,"saturatedFat":null,"sugar":null,"fibre":null,"salt":null,"water":null,"alcohol":null}', 'manual');
insert into app.water_entries (id, user_id, date, amount_ml) values ('0000000b-0000-4000-8000-0000000000bf', '0000000b-0000-4000-8000-00000000000b', '2026-11-02', 500);
insert into app.favourite_foods (id, user_id, food_source, food_ref, name)
values ('0000000b-0000-4000-8000-0000000000b0', '0000000b-0000-4000-8000-00000000000b', 'custom', '0000000b-0000-4000-8000-0000000000bd', 'Seed food B');

-- Recipes and dishes (task 3.9): a recipe and a dish cooked from it each (synced, written as their own user).
select set_config('request.jwt.claims', '{"sub":"0000000a-0000-4000-8000-00000000000a"}', false);
insert into app.recipes (id, user_id, name, ingredients, servings)
values ('0000000a-0000-4000-8000-000000000a03', '0000000a-0000-4000-8000-00000000000a', 'Seed recipe A',
  '[{"foodSource":"custom","foodRef":"0000000a-0000-4000-8000-0000000000ad","name":"Seed food A","amount":400,
     "amountUnit":"g","nutrients":{"energyKcal":1000}}]', 4);
insert into app.dishes (id, user_id, recipe_id, name, ingredients, servings, cooked_on)
select '0000000a-0000-4000-8000-000000000a04', user_id, id, name, ingredients, servings, '2026-11-02'
from app.recipes where id = '0000000a-0000-4000-8000-000000000a03';
select set_config('request.jwt.claims', '{"sub":"0000000b-0000-4000-8000-00000000000b"}', false);
insert into app.recipes (id, user_id, name, ingredients, servings)
values ('0000000b-0000-4000-8000-000000000b03', '0000000b-0000-4000-8000-00000000000b', 'Seed recipe B',
  '[{"foodSource":"custom","foodRef":"0000000b-0000-4000-8000-0000000000bd","name":"Seed food B","amount":400,
     "amountUnit":"g","nutrients":{"energyKcal":1000}}]', 4);
insert into app.dishes (id, user_id, recipe_id, name, ingredients, servings, cooked_on)
select '0000000b-0000-4000-8000-000000000b04', user_id, id, name, ingredients, servings, '2026-11-02'
from app.recipes where id = '0000000b-0000-4000-8000-000000000b03';
select set_config('request.jwt.claims', '', false);
