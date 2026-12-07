-- Open Food Facts (task 3.2): ownership, RLS and grants of the OFF dataset (app.off_*), and the one way to write it.
-- Hand-written. The dataset is global and not personal data: every runtime role reads all of it, none writes its
-- tables directly. Products are written only through app.off_upsert_products(), which the API calls to cache a barcode
-- lookup, and app.off_import_products(), which the DACH importer (packages/db/scripts/import-off.mjs, migration role)
-- calls for a dump or delta file. Both are SECURITY DEFINER as enduva_owner (the only role with a write policy) and
-- write through app.off_write(), so every path normalises and guards the same way.
--
-- The normalisation below is how we adapt OFF data (ODbL 4.6: this file and the importer are the published method of
-- making the alterations, linked from the data-sources page):
--   * barcode: digits only; 9 to 12 digits are zero-padded to EAN-13 (UPC-A), as OFF stores them;
--   * names: `product_name_de`/`_en`, else `product_name` for the product's own language (de or en), else
--     `product_name` as the English name; whitespace collapsed and trimmed (a blank name counts as missing), at most
--     200 characters;
--   * brand: the first of `brands`; quantity as printed; basis `ml` when the quantity is a volume, else `g`;
--   * nutrients per 100 g/ml (`<name>_100g`): a value that is no number or out of range is dropped (missing, never
--     0); energy in kcal is derived from kJ (÷ 4.184) when only kJ is given, and the other way round; alcohol, which
--     OFF gives in % vol, is converted to g (× 0.789); nothing for products marked "no nutrition data";
--   * serving: `serving_quantity` as a `portion`, only when it is in g and the product's basis is g (a volume serving
--     is dropped: its mass is unknown);
--   * version: `last_modified_t` is kept; a product older than the stored version of its barcode is not written, nor
--     one without a version over a dated one.

alter table app.off_products owner to enduva_owner;
alter table app.off_products enable row level security;
alter table app.off_products force row level security;
create policy read_dataset on app.off_products for select to enduva_api, enduva_worker using (true);
grant select on app.off_products to enduva_api, enduva_worker;
create policy write_dataset on app.off_products for all to enduva_owner using (true) with check (true);

alter table app.off_nutrients owner to enduva_owner;
alter table app.off_nutrients enable row level security;
alter table app.off_nutrients force row level security;
create policy read_dataset on app.off_nutrients for select to enduva_api, enduva_worker using (true);
grant select on app.off_nutrients to enduva_api, enduva_worker;
create policy write_dataset on app.off_nutrients for all to enduva_owner using (true) with check (true);

alter table app.off_translations owner to enduva_owner;
alter table app.off_translations enable row level security;
alter table app.off_translations force row level security;
create policy read_dataset on app.off_translations for select to enduva_api, enduva_worker using (true);
grant select on app.off_translations to enduva_api, enduva_worker;
create policy write_dataset on app.off_translations for all to enduva_owner using (true) with check (true);

alter table app.off_servings owner to enduva_owner;
alter table app.off_servings enable row level security;
alter table app.off_servings force row level security;
create policy read_dataset on app.off_servings for select to enduva_api, enduva_worker using (true);
grant select on app.off_servings to enduva_api, enduva_worker;
create policy write_dataset on app.off_servings for all to enduva_owner using (true) with check (true);

-- A number in [0, max] from an OFF value (a JSON number, or a string such as "12,5"), else null. Rounded to 6 decimals
-- before the cast, so a tiny value such as 1e-400 becomes 0 instead of underflowing float8 or real.
create function app.off_number(p_value jsonb, p_max float8) returns float8
  language sql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
    select round(v, 6)::float8 from (
      select case
        when jsonb_typeof(p_value) = 'number' then (p_value #>> '{}')::numeric
        when jsonb_typeof(p_value) = 'string' and p_value #>> '{}' ~ '^\s*[0-9]{1,6}([.,][0-9]{1,6})?\s*$'
          then replace(btrim(p_value #>> '{}'), ',', '.')::numeric
      end as v
    ) s
    where v >= 0 and v <= p_max::numeric
  $$;

-- One OFF product (API or dump JSON) as the row we store, or null if it has no valid barcode or no name.
create function app.off_normalise(p jsonb) returns jsonb
  language plpgsql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_code text := btrim(p ->> 'code');
    v_any text := left(nullif(btrim(regexp_replace(p ->> 'product_name', '\s+', ' ', 'g')), ''), 200);
    v_de text := left(nullif(btrim(regexp_replace(p ->> 'product_name_de', '\s+', ' ', 'g')), ''), 200);
    v_en text := left(nullif(btrim(regexp_replace(p ->> 'product_name_en', '\s+', ' ', 'g')), ''), 200);
    v_quantity text := left(nullif(btrim(p ->> 'quantity'), ''), 100);
    v_n jsonb := case when jsonb_typeof(p -> 'nutriments') = 'object' then p -> 'nutriments' else '{}' end;
    v_kcal float8;
    v_kj float8;
    v_serving float8;
    v_basis text;
    v_modified float8 := nullif(app.off_number(p -> 'last_modified_t', 9999999999), 0);
  begin
    if jsonb_typeof(p) is distinct from 'object' or v_code is null or v_code !~ '^[0-9]{8,14}$' then
      return null;
    end if;
    if length(v_code) between 9 and 12 then
      v_code := lpad(v_code, 13, '0');
    end if;
    v_de := coalesce(v_de, case when p ->> 'lang' = 'de' then v_any end);
    v_en := coalesce(v_en, case when p ->> 'lang' = 'en' then v_any end);
    if v_de is null and v_en is null then
      v_en := v_any;
    end if;
    if v_en is null and v_de is null then
      return null;
    end if;
    if p ->> 'no_nutrition_data' in ('on', 'true', '1') then
      v_n := '{}';
    end if;
    v_kcal := app.off_number(v_n -> 'energy-kcal_100g', 900);
    v_kj := app.off_number(v_n -> 'energy-kj_100g', 3800);
    v_kcal := coalesce(v_kcal, round((v_kj / 4.184)::numeric, 1)::float8);
    v_kj := coalesce(v_kj, round((v_kcal * 4.184)::numeric, 1)::float8);
    v_basis := case
      when lower(p ->> 'product_quantity_unit') = 'ml' or v_quantity ~* '[0-9]\s*(ml|cl|dl|l)\M' then 'ml'
      else 'g'
    end;
    if v_basis = 'g' and coalesce(lower(btrim(p ->> 'serving_quantity_unit')), 'g') = 'g' then
      v_serving := nullif(app.off_number(p -> 'serving_quantity', 5000), 0);
    end if;
    return jsonb_build_object(
      'barcode', v_code,
      'brand', left(nullif(btrim(split_part(p ->> 'brands', ',', 1)), ''), 100),
      'quantity', v_quantity,
      'basis', v_basis,
      'completeness', app.off_number(p -> 'completeness', 1),
      'name_de', v_de,
      'name_en', v_en,
      'serving', v_serving,
      'modified', v_modified,
      'nutrients', jsonb_strip_nulls(jsonb_build_object(
        'energy-kcal', v_kcal,
        'energy-kj', v_kj,
        'proteins', app.off_number(v_n -> 'proteins_100g', 100),
        'fat', app.off_number(v_n -> 'fat_100g', 100),
        'saturated-fat', app.off_number(v_n -> 'saturated-fat_100g', 100),
        'carbohydrates', app.off_number(v_n -> 'carbohydrates_100g', 100),
        'sugars', app.off_number(v_n -> 'sugars_100g', 100),
        'fiber', app.off_number(v_n -> 'fiber_100g', 100),
        'salt', app.off_number(v_n -> 'salt_100g', 100),
        'alcohol', round((app.off_number(v_n -> 'alcohol_100g', 100) * 0.789)::numeric, 2)::float8
      ))
    );
  end
  $$;

-- Writes up to 1000 OFF products (a JSON array of product objects): normalises each, skips the unusable ones and
-- those older than the stored version (`last_modified_t`), and replaces the stored product of every other barcode.
-- Of several products with one barcode the newest wins. Returns how many were written. Modes:
--   * 'lookup' (API cache): inserts or replaces;
--   * 'import' (full DACH import): inserts or replaces, and marks every given product as kept by this import
--     (`imported_at = now()`, also when its stored version is newer);
--   * 'delta' (delta file): replaces products that are stored already, never adds one, so a delta can't grow the
--     imported subset.
create function app.off_write(p_products jsonb, p_mode text) returns integer
  language plpgsql
  volatile
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_all jsonb;
    v_rows jsonb;
  begin
    if jsonb_typeof(p_products) is distinct from 'array' or jsonb_array_length(p_products) > 1000 then
      raise exception 'OFF writes take an array of at most 1000 products' using errcode = '22023';
    end if;
    if p_mode is null or p_mode not in ('lookup', 'import', 'delta') then
      raise exception 'unknown OFF write mode %', p_mode using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(s.n), '[]') into v_all
    from (
      select distinct on (n ->> 'barcode') n
      from jsonb_array_elements(p_products) e
      cross join lateral app.off_normalise(e.value) n
      where n is not null
      order by n ->> 'barcode', (n ->> 'modified')::float8 desc nulls last
    ) s;
    -- The version check runs in the write that locks the product row, so a concurrent writer of the same barcode waits
    -- and is then checked against the committed version. A product is replaced only by one at least as new; one
    -- without a known version never replaces a dated one. A delta only updates, so it can't re-add a product deleted
    -- in the meantime. The written barcodes drive the child rows.
    if p_mode = 'delta' then
      with written as (
        update app.off_products o
        set brand = r.brand, quantity = r.quantity, basis = r.basis, completeness = r.completeness, synced_at = now(),
            modified_at = to_timestamp(r.modified)
        from jsonb_to_recordset(v_all)
          r(barcode text, brand text, quantity text, basis text, completeness real, modified float8)
        where o.barcode = r.barcode
          and (o.modified_at is null or to_timestamp(r.modified) >= o.modified_at)
        returning o.barcode
      )
      select coalesce(jsonb_agg(n), '[]') into v_rows
      from jsonb_array_elements(v_all) n
      where n ->> 'barcode' in (select barcode from written);
    else
      with written as (
        insert into app.off_products as o (barcode, brand, quantity, basis, completeness, synced_at, modified_at)
        select r.barcode, r.brand, r.quantity, r.basis, r.completeness, now(), to_timestamp(r.modified)
        from jsonb_to_recordset(v_all)
          r(barcode text, brand text, quantity text, basis text, completeness real, modified float8)
        on conflict (barcode) do update
          set brand = excluded.brand, quantity = excluded.quantity, basis = excluded.basis,
              completeness = excluded.completeness, synced_at = excluded.synced_at, modified_at = excluded.modified_at
          where o.modified_at is null or excluded.modified_at >= o.modified_at
        returning o.barcode
      )
      select coalesce(jsonb_agg(n), '[]') into v_rows
      from jsonb_array_elements(v_all) n
      where n ->> 'barcode' in (select barcode from written);
    end if;

    insert into app.off_nutrients (barcode, values)
    select r.barcode, r.nutrients
    from jsonb_to_recordset(v_rows) r(barcode text, nutrients jsonb)
    on conflict (barcode) do update set values = excluded.values;

    delete from app.off_translations t
    using jsonb_to_recordset(v_rows) r(barcode text)
    where t.barcode = r.barcode;
    insert into app.off_translations (barcode, locale, name, search_key)
    select r.barcode, l.locale, l.name, left(app.food_search_key(l.name || coalesce(' ' || r.brand, '')), 400)
    from jsonb_to_recordset(v_rows) r(barcode text, brand text, name_de text, name_en text)
    cross join lateral (values ('de', r.name_de), ('en', r.name_en)) l(locale, name)
    where l.name is not null;

    delete from app.off_servings s
    using jsonb_to_recordset(v_rows) r(barcode text)
    where s.barcode = r.barcode;
    insert into app.off_servings (barcode, unit, grams)
    select r.barcode, 'portion', round(r.serving::numeric, 2)
    from jsonb_to_recordset(v_rows) r(barcode text, serving float8)
    where r.serving >= 0.01;

    if p_mode = 'import' then
      update app.off_products o set imported_at = now()
      from jsonb_to_recordset(v_all) r(barcode text)
      where o.barcode = r.barcode;
    end if;

    return jsonb_array_length(v_rows);
  end
  $$;

-- The API's barcode lookup cache. SECURITY DEFINER as enduva_owner, so enduva_api can cache a lookup without any write
-- grant on the tables, and only in this shape.
create function app.off_upsert_products(p_products jsonb) returns integer
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  return app.off_write(p_products, 'lookup');

-- The DACH importer: `p_delta` false for a full import ('import'), true for a delta file ('delta'). Not granted to any
-- runtime role. After a full import, the importer deletes the imported products it no longer keeps
-- (`imported_at < now()` in the same transaction).
create function app.off_import_products(p_products jsonb, p_delta boolean) returns integer
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  return app.off_write(p_products, case when p_delta then 'delta' else 'import' end);

-- The search key calls extensions.unaccent; the owner needs the schema to run it inside off_write.
grant usage on schema extensions to enduva_owner;
alter function app.food_search_key(text) owner to enduva_owner;
alter function app.off_number(jsonb, float8) owner to enduva_owner;
alter function app.off_normalise(jsonb) owner to enduva_owner;
alter function app.off_write(jsonb, text) owner to enduva_owner;
alter function app.off_upsert_products(jsonb) owner to enduva_owner;
alter function app.off_import_products(jsonb, boolean) owner to enduva_owner;
revoke all on function app.off_number(jsonb, float8) from public;
revoke all on function app.off_normalise(jsonb) from public;
revoke all on function app.off_write(jsonb, text) from public;
revoke all on function app.off_upsert_products(jsonb) from public;
revoke all on function app.off_import_products(jsonb, boolean) from public;
grant execute on function app.off_upsert_products(jsonb) to enduva_api;
