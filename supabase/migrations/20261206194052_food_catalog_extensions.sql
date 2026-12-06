-- Food catalog (task 3.1): pg_trgm for substring and similarity search over food names. Hand-written. Supabase keeps
-- extensions in the `extensions` schema, which the API's search path doesn't include: queries name its operators and
-- functions schema-qualified (or set no search path at all, as the operator classes in indexes are qualified).
create extension if not exists pg_trgm with schema extensions;
