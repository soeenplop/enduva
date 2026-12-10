-- Match closed compounds against names with a space or hyphen.
set role enduva_owner;

create function app.food_search_compact(p_text text) returns text
  language sql
  immutable
  parallel safe
  strict
  return pg_catalog.regexp_replace(app.food_search_key(p_text) collate "C", '[^a-z0-9]+', '', 'g');

revoke all on function app.food_search_compact(text) from public;
grant execute on function app.food_search_compact(text) to enduva_api, enduva_worker;

reset role;
