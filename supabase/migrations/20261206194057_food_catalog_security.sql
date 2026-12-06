-- Food catalog (task 3.1): ownership, RLS and grants of the BLS 4.0 dataset (app.bls_*). Hand-written.
-- The dataset is global and not personal data: every runtime role reads all of it, none writes it. Only the importer
-- (packages/db/scripts/import-bls.mjs, run with the migration role) replaces it. Each dataset keeps its own tables;
-- Open Food Facts (3.2) and custom foods (3.3) get theirs, never these.

alter table app.bls_foods owner to enduva_owner;
alter table app.bls_foods enable row level security;
alter table app.bls_foods force row level security;
create policy read_dataset on app.bls_foods for select to enduva_api, enduva_worker using (true);
grant select on app.bls_foods to enduva_api, enduva_worker;

alter table app.bls_nutrients owner to enduva_owner;
alter table app.bls_nutrients enable row level security;
alter table app.bls_nutrients force row level security;
create policy read_dataset on app.bls_nutrients for select to enduva_api, enduva_worker using (true);
grant select on app.bls_nutrients to enduva_api, enduva_worker;

alter table app.bls_translations owner to enduva_owner;
alter table app.bls_translations enable row level security;
alter table app.bls_translations force row level security;
create policy read_dataset on app.bls_translations for select to enduva_api, enduva_worker using (true);
grant select on app.bls_translations to enduva_api, enduva_worker;

alter table app.bls_servings owner to enduva_owner;
alter table app.bls_servings enable row level security;
alter table app.bls_servings force row level security;
create policy read_dataset on app.bls_servings for select to enduva_api, enduva_worker using (true);
grant select on app.bls_servings to enduva_api, enduva_worker;
