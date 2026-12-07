-- Open Food Facts (task 3.2): the search key of a food name, lowercase and without accents ("Käse" → "kase").
-- Hand-written. unaccent() is only STABLE (its dictionary could change), so it can't be indexed directly; this wrapper
-- names the dictionary explicitly and is declared IMMUTABLE, the usual way to index unaccented text. The OFF dataset
-- stores the key per name (app.off_translations.search_key) and indexes it with pg_trgm, as it is far larger than BLS.
create function app.food_search_key(p_text text) returns text
  language sql
  immutable
  parallel safe
  strict
  return pg_catalog.lower(extensions.unaccent('extensions.unaccent'::regdictionary, p_text));

revoke all on function app.food_search_key(text) from public;
grant execute on function app.food_search_key(text) to enduva_api, enduva_worker;
