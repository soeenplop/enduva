-- Tighten `enduva_worker`'s SELECT grants to the tables background jobs actually read (#407, follow-up from #400).
-- Hand-written.
--
-- Every other table in `app` is genuinely read by at least one worker job:
--   * all 43 tables in `EXPORTED_TABLES` (apps/api/src/data-export/inventory.ts) are read by the data-export builder
--     under `withActiveUser` (`withWorkerTx`), alongside job-specific reads (AI context, training load, Hevy sync,
--     activity import, sync purge, account deletion);
--   * `account_deletions`, `training_load_recompute`, `workout_load_backfill`, `sync_state` and `privacy_log_binding`
--     are read by account deletion/reconciliation, training-load recompute/backfill, sync purge and privacy-log binding;
--   * `bls_nutrients`, `bls_translations`, `off_products`, `off_nutrients` and `off_translations` are read by AI
--     nutrition catalog matching (`searchScoredFoods`) when no separate food-catalog database is configured.
--
-- The five tables below are never read by any worker job:
--   * `device_links` holds short-lived Watch link code hashes (not exported; account deletion cascades from `profiles`
--     as the table owner, `enduva_owner`);
--   * `sync_entities` is only referenced by `sync_mutations`'s foreign key (checked as `enduva_owner`);
--   * `bls_foods`, `bls_servings` and `off_servings` are only read by the API's food-detail endpoints (`bls.find`,
--     `findOffProduct`), never by the worker's catalog search.

revoke select on app.device_links from enduva_worker;
alter policy own_rows on app.device_links to enduva_api;

revoke select on app.sync_entities from enduva_worker;
alter policy read_all on app.sync_entities to enduva_api;

revoke select on app.bls_foods from enduva_worker;
alter policy read_dataset on app.bls_foods to enduva_api;

revoke select on app.bls_servings from enduva_worker;
alter policy read_dataset on app.bls_servings to enduva_api;

revoke select on app.off_servings from enduva_worker;
alter policy read_dataset on app.off_servings to enduva_api;
