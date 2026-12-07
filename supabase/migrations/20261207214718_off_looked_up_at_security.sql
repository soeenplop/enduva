-- Open Food Facts (task 3.2): a barcode lookup stamps `off_products.looked_up_at`, so the DACH importer knows which
-- products the API has fetched. Hand-written. After a full import, import-off.mjs only clears `imported_at` of the
-- products it no longer keeps when a lookup fetched them (they stay cached), and deletes the others.
set role enduva_owner;

create or replace function app.off_upsert_products(p_products jsonb) returns integer
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_written integer := app.off_write(p_products, 'lookup');
  begin
    update app.off_products o set looked_up_at = now()
    from jsonb_array_elements(p_products) e
    cross join lateral app.off_normalise(e.value) n
    where n is not null and o.barcode = n ->> 'barcode';
    return v_written;
  end
  $$;

reset role;
