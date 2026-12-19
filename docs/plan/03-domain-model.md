# 03 — Domain Model

A first sketch. Column details are settled per feature PR. Conventions:

- `id uuid` (UUIDv7, can be generated on the client). `user_id` references `auth.users`.
- `created_at`, `updated_at`, `deleted_at` (soft delete for synced entities), `version bigint` (sync), `change_seq bigint` (per-user change feed).
- Every user-owned table has RLS `user_id = (select app.current_user_id())`, the `sub` of the transaction-local claims ([ADR-0002](../adr/0002-db-access-and-rls.md#identity-transaction-local-claims)).
- SI units in storage: metres, seconds, kilograms, grams, kcal, bpm.

```mermaid
erDiagram
  PROFILE ||--o{ ACTIVITY : owns
  PROFILE ||--o{ WORKOUT : owns
  PROFILE ||--o{ ROUTINE : owns
  PROFILE ||--o{ DIARY_ENTRY : owns
  PROFILE ||--o{ BODY_METRIC : owns
  PROFILE ||--o{ TRAINING_PLAN : owns
  PROFILE ||--|| NUTRITION_GOAL : has
  PROFILE ||--o{ MEDICATION_PERIOD : owns
  PROFILE ||--o{ ENTITLEMENT : has

  ACTIVITY ||--o| ACTIVITY_STREAMS : has

  ROUTINE ||--o{ ROUTINE_EXERCISE : contains
  ROUTINE_EXERCISE }o--|| EXERCISE : uses
  WORKOUT ||--o{ WORKOUT_EXERCISE : contains
  WORKOUT_EXERCISE ||--o{ WORKOUT_SET : has
  WORKOUT_EXERCISE }o--|| EXERCISE : uses
  WORKOUT }o--o| ROUTINE : from

  DIARY_ENTRY }o--o| FOOD_REF : "references bls, off or custom"
  DIARY_ENTRY }o--o| DISH : "eats a share of"
  DISH }o--o| RECIPE : "cooked from"
  RECIPE ||--o{ INGREDIENT : "has (jsonb)"
  DISH ||--o{ INGREDIENT : "has a snapshot (jsonb)"
  INGREDIENT }o--o| FOOD_REF : references

  TRAINING_PLAN ||--o{ PLANNED_SESSION : has
  PLANNED_SESSION }o--o| ACTIVITY : completed_by
  PLANNED_SESSION }o--o| WORKOUT : completed_by
```

## Account

| Entity | Key fields |
| --- | --- |
| `profiles` | `user_id` (PK), display_name, avatar_path, birth_date, sex, height_cm, locale (`de`/`en`), locale_set_at (null until the user chose the locale), time_zone, role (`user`/`admin`), onboarding_completed_at |
| `user_settings` | theme, week_start, weight units, daily water target, last Apple device report, notification prefs, health_sync settings ([settings parity](settings-parity.md)) |
| `consents` | user_id, purpose (`health_data`/`ai_nutrition`/`ai_coach`), consent_version, granted_at, revoked_at. One active row per purpose (ADR-0002) |
| `entitlements` | user_id, tier (`free`/`premium`), source (`manual`/`app_store`/`web`), valid_until |
| `ai_usage` | user_id, feature, model, input/output tokens, cost_estimate, created_at |
| `ai_quota_overrides` | user_id (PK), daily_quota, updated_by, updated_at. A user's AI quota when an admin set one (ADR-0012) |
| `feature_flags` | key (PK, `ai_kill_switch`), enabled, updated_by, updated_at. Global; a missing row is off (ADR-0012) |
| `admin_audit_log` | actor_id, action, target_user_id (null once that account is deleted), details, created_at. Append-only (ADR-0012) |
| `data_exports` | user_id, status (`pending`/`ready`/`failed`/`expired`), requested_at, completed_at, expires_at. The ZIP is at `exports/<user_id>/<id>.zip` |

## Endurance

| Entity | Key fields |
| --- | --- |
| `activities` | sport (`run`/`ride`/`hike`/`swim_pool`/`swim_open_water`/`other`), sub_type (indoor/trail/…; for `other` the HealthKit type, e.g. padel/hiit, ADR-0006), started_at, time_zone, duration_s, moving_time_s, distance_m, elevation_gain_m, avg/max HR, avg pace/speed, avg cadence, energy_kcal, rpe, title, description, private_notes, source (`healthkit`/`fit`/`gpx`/`tcx`/`manual`), external_id, device, visibility (`private`/`link`, with 1.10), `laps` (jsonb: index, kind `auto_km`/`device_lap`/`pool_length`, start offset, duration, distance, avg HR, avg speed; ADR-0003) |
| `activity_load` | activity_id, load_value, method (`hrtss`/`rtss`/`stss`/`srpe_if`), all on the TSS-equivalent scale, thresholds_version, is_estimate |
| `user_thresholds` | hr_max, hr_rest, lthr, threshold_pace, css (swim), source (`auto`/`user`/`healthkit`), valid_from |
| `daily_training_load` | user_id, date (local), load, ctl, atl, tsb (derived, recomputed by job) |
| `activity_streams` | activity_id, sample_count, duration_s, channels, downsampled `preview` (charts), `route_polyline` (encoded), `splits`, `revision`. The full stream is a gzip JSON object `activity-streams/<user_id>/<activity_id>/<revision>.json.gz` (ADR-0003) |
| `activity_files` | original upload (Storage path), parse status |
| `share_links` | target type/id, token, created_at, revoked_at |

Full streams live in Storage, one object per activity; the database keeps only what the list and detail need fast ([ADR-0003](../adr/0003-activity-streams.md)).

## Strength

| Entity | Key fields |
| --- | --- |
| `exercises` | owner_user_id (null = global), slug, equipment, primary/secondary muscles, mechanic, force, type (`weight_reps`/`bodyweight_reps`/`weighted_bodyweight`/`assisted_bodyweight`/`duration`/`distance_duration`), source + source_id |
| `exercise_translations` | exercise_id, locale, name, aliases[], instructions |
| `routine_folders` | name, sort_order |
| `routines` | folder_id, name, notes, sort_order, `exercises` (jsonb, ordered: exercise_id, superset_group, rest_s, notes, target sets with kind, reps/reps_max, weight, duration, distance, RPE) |
| `workouts` | routine_id?, title, started_at, ended_at, time_zone, notes, source (`ios`/`watch`/`web`), recording_mode (`watch_only`/`mirrored`/`phone_only`/`none`), healthkit_save_owner (`watch`/`iphone`/`none`), healthkit_status (`recording`/`saved`/`lost`), healthkit_workout_uuid, avg/max HR, energy_kcal, rpe |
| `workout_exercises` | workout_id, exercise_id, sort_order, superset_group, notes |
| `workout_load` | workout_id, load_value, method (`srpe_if`, session RPE × elapsed time on the TSS-equivalent scale; ADR-0006), intensity_factor, workout_version, local_date (task 2.12) |
| `workout_sets` | workout_exercise_id, sort_order, kind (`normal`/`warmup`/`drop`/`failure`), weight_kg, reps, duration_s, distance_m, rpe, rir, completed_at |
| `personal_records` | (derived) exercise_id, kind (`max_weight`/`est_1rm`/`max_volume_set`/`max_reps`), value, workout_set_id, achieved_at |

Routine folders, routines, workouts, workout exercises and workout sets are synced entities (task 2.2). A routine is
one entity with its exercises as jsonb, because the editor saves it as a whole. A workout's exercises and sets are
entities of their own, so the Watch and the iPhone can log sets of the same workout concurrently without conflicts.
Their parents are composite foreign keys `(parent_id, user_id)`, so a child always belongs to a parent of the same
user. Exercise, routine and folder ids are plain references without a foreign key: a custom exercise can be deleted
and a routine or folder purged while the workouts and routines that name them stay.

## Nutrition

| Entity | Key fields |
| --- | --- |
| **BLS dataset** (CC BY 4.0): `bls_foods`, `bls_nutrients`, `bls_translations`, `bls_servings` | BLS code (PK), category, nutrients per 100 g, de/en names. Read-only, replaced by the importer |
| **OFF dataset** (ODbL): `off_products`, `off_nutrients`, `off_translations`, `off_servings` | barcode (PK), brand, nutrients per 100 g/ml, basis, quantity, completeness/quality score, last_synced_at. Only OFF-derived data, so the **ODbL offer export is scoped to these tables** |
| **Custom foods** (private, synced): `custom_foods` | user_id, name, brand, basis (`g`/`ml`), nutrients per 100 g/ml, servings (jsonb), origin (`manual`/`ai_estimate`). RLS. Never part of the OFF/BLS datasets or the OFF export |
| Food reference (type) | **Source-qualified reference** `(food_source, food_ref)` with `food_source ∈ {bls, off, custom}`, used by diary entries, recipe ingredients and favourites instead of a shared `food_id` |
| Search | `search_foods(query, locale, user)` composes per-dataset queries (no shared table) |
| `recipes` (synced) | private, reusable (3.9): name, ingredients (jsonb, ≤ 50: `(food_source, food_ref)` or a free ingredient, name, amount + unit, **nutrient snapshot** of the amount), yield: servings and/or total cooked grams. Totals are the ingredients' sums, computed (packages/domain → `dish.ts`), and stay within one diary entry's nutrient caps, so the whole batch can always be logged |
| `dishes` (synced, health data) | a cooked batch (3.9), from a recipe (`recipe_id`, no FK) or ad hoc: name, its own **ingredient snapshot** (later recipe edits don't change it), yield, `cooked_on`, `finished` (off the leftovers without logging the rest). Remainder = 1 − the shares of its live diary entries; a dish with a remainder is a leftover. A portion is never more than the remainder; within rounding of it (four-decimal shares) it logs exactly the remainder. `recipe_id` must name a recipe of the same account when set or changed. Logged foods of one day can be **combined into a dish** afterwards (#675): their foods, amounts and snapshots become the ingredients of a new ad hoc dish, and one entry eating the whole dish replaces them, so the day's totals stay the same |
| `diary_entries` (synced) | date (local), meal (`breakfast`/`lunch`/`dinner`/`snack`), `(food_source, food_ref)` or quick-add (both null), name, amount + unit (`g`/`ml`), serving unit + count, **nutrient snapshot** of the logged amount, source (`manual`/`barcode`/`ai_photo`/`ai_text`). A portion of a dish: `dish_id` + `dish_fraction` (share eaten, 0–1; no food then; a dish of the same account; set through the dish operations or the sync push, not the generic entry endpoints; synced only to clients naming the `dishes` sync feature; 3.9). Later: ai_recognition_id (3.8), healthkit_sample_ids (3.7b) |
| `water_entries` (synced) | date, amount_ml |
| `favourite_foods` (synced) | user_id, `(food_source, food_ref)`, name when marked; one live row per food. Recents are derived from the entries |
| `nutrition_goals` | one row per user (REST only, not synced): goal type (`lose`/`maintain`/`gain`), pace kg/week, optional protein g/kg and fat share, activity source (#496): `estimate` from the activity level (exercise included) or `measure` from Apple Health's all-day active energy, with a credit share (0–1 in 0.1 steps, default 0.7) and an averaging window of 1–7 days (default 7) |
| `daily_active_energy` | REST only, not synced (#496): the user's all-day active kcal per local day from Apple Health (Enduva's own samples excluded), today's as a running total. The iPhone also sends resting kcal for completed days with positive HealthKit energy in every hourly bucket independently of active samples. Partial hourly coverage clears the corresponding resting total. Empty results can mean denied access, so they preserve it, as do failed reads and older clients. Health data: written only with the `health_data` consent, exported, deleted with the account |
| `medication_periods` | REST only, not synced (#488): substance (`semaglutide`/`tirzepatide`/`liraglutide`/`dulaglutide` or `other` + free text), start and optional end date (inclusive), dose amount + unit (`mg`/`mcg`), frequency (`daily`/`weekly`), effect on the kcal target chosen by the user (`none`, `fixed` kcal/day, `percent` of the computed target). Special-category health data: written only with the `health_data` consent, exported, deleted with the account, never sent to AI |
| `daily_targets` | not stored: `GET /v1/nutrition/targets` computes the kcal and macro targets per request from the goal, the profile (sex, birth date, height), the latest weight/body fat on or before the day, the TDEE (BMR × activity factor, or the mean resting energy of available days in the preceding seven local dates, falling back to BMR, plus the credited average of the window's daily active energy with missing days as 0. Without activity data the resting basis is multiplied by 1.2) and the effect of the medication period active on the day (the latest start wins; the floor still applies). Macros never exceed the kcal target; a protein target above it is capped and flagged (`proteinCapped`). `target.breakdown` explains the kcal target (#654): BMR formula and inputs, activity basis, factor and added kcal, the goal's daily delta and what the floor added, in whole kcal that add up to `tdeeKcal` and `totalKcal` |
| `ai_recognitions` | input (photo path, text), model output (items, questions), answers, final items, status |

Diary entries store a **nutrient snapshot**, so later changes to food data don't rewrite history.

## Body

| Entity | Key fields |
| --- | --- |
| `body_metrics` (synced) | kind (`weight` kg, `body_fat` %, circumferences in cm: `waist`/`hip`/`chest`/`neck`/`upper_arm`/`thigh`), value, measured_at, time_zone, source (`manual`/`healthkit`), external_id (the HealthKit sample UUID, unique per source, tombstones included). VO2max has its own tables (1.13) |

## Plans & coach

| Entity | Key fields |
| --- | --- |
| `training_plans` | name, goal (text), focus (`endurance`/`strength`/`hybrid`), status (`draft`/`active`/`completed`/`archived`; `draft`: a generated plan not accepted yet, #695), source (`manual`/`ai`), start/end date. `ai_prompt`, `ai_model`: the prompt version and model of an `ai` plan (4.2, [ADR-0009](../adr/0009-training-plans.md)) |
| `planned_sessions` | plan_id, date, original_date, sort_order, kind (`endurance`/`strength`/`rest`), sport, title, notes, targets (JSON: duration, distance, zone, structured workout of warm-up, interval blocks and cool-down) or routine_id, status (`planned`/`done`/`skipped`/`moved`), completed_activity_id / completed_workout_id, completion_source (`auto`/`manual`); workoutkit_scheduled_id comes with 4.4. Completion matching: ADR-0009 |
| `coach_messages`, `coach_changes` | one user-deletable chat thread, tool calls logged; each change a tool made with its card and the rows' state before it, for undo ([ADR-0011](../adr/0011-coach-chat-tools-and-undo.md)) |

## Sync

| Entity | Key fields |
| --- | --- |
| `sync_state` | user_id (PK), last_seq, seq_xact, purged_seq. Locked and incremented per write transaction, so `change_seq` follows commit order (ADR-0004) |
| `sync_entities` | name (PK): the registered synced entity keys |
| `sync_mutations` | (user_id, mutation_id) unique, entity (→ sync_entities), entity_id, op, base_version, status, result_version, reason code, applied_at. Content-free: no server record (ADR-0004) |
| `change_seq` column | on every synced table, plus tombstones (soft-deleted rows, retained for 90 days) |
| `devices` | user_id, kind (`iphone`/`watch`/`web`), name, auth session ID, last_seen_at, revoked_at |
