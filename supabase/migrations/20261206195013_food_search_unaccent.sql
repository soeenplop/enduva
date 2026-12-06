-- Food search (task 3.1): unaccent, so "kase" finds "Käse". Hand-written. Like pg_trgm it lives in `extensions`,
-- and the search names its functions schema-qualified (extensions.unaccent, extensions.similarity, …). The runtime
-- roles need USAGE on that schema to call them; it holds only extension objects (Supabase grants the same to its own
-- Data API roles), and nothing in `app` changes.
create extension if not exists unaccent with schema extensions;
grant usage on schema extensions to enduva_api, enduva_worker;
