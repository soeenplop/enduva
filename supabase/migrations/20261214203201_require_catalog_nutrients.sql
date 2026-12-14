-- Reject empty nutrition before version selection for lookups, snapshots and deltas.
set role enduva_owner;
create or replace function app.off_normalise(p jsonb) returns jsonb
  language plpgsql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_result jsonb;
    v_code text := btrim(p ->> 'code');
    v_any text := left(nullif(btrim(regexp_replace(p ->> 'product_name', '\s+', ' ', 'g')), ''), 200);
    v_de text := left(nullif(btrim(regexp_replace(p ->> 'product_name_de', '\s+', ' ', 'g')), ''), 200);
    v_en text := left(nullif(btrim(regexp_replace(p ->> 'product_name_en', '\s+', ' ', 'g')), ''), 200);
    v_raw_quantity text := nullif(btrim(p ->> 'quantity'), '');
    v_quantity text := left(v_raw_quantity, 100);
    v_n jsonb := case when jsonb_typeof(p -> 'nutriments') = 'object' then p -> 'nutriments' else '{}' end;
    v_kcal float8;
    v_kj float8;
    v_serving float8;
    v_package float8;
    v_is_volume boolean;
    v_is_liquid boolean;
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
    -- Explicit `nutrition_data_per = '100ml'` always selects `ml`. Legacy OFF records often store `100g` (or omit
    -- `nutrition_data_per`) for liquids whose `*_100g` nutriments are per 100 ml, so volume-packaged liquids
    -- (beverages, cooking oils, vinegars, soy sauces, liquid seasonings, soups/broths, syrups) also select `ml`,
    -- while volume-packaged non-liquids (e.g. ice cream tubs) and weight-packaged powders stay `g`.
    v_is_volume := lower(btrim(p ->> 'product_quantity_unit')) = 'ml'
      or v_quantity ~* '[0-9]\s*(ml|cl|dl|l)\M';
    v_is_liquid := jsonb_typeof(p -> 'categories_tags') = 'array'
      and (p -> 'categories_tags') ?| array[
        'en:beverages',
        'en:oils',
        'en:vegetable-oils',
        'en:vinegars',
        'en:soy-sauces',
        'en:liquid-seasonings',
        'en:soups',
        'en:broths',
        'en:syrups'
      ];
    v_basis := case
      when lower(btrim(p ->> 'nutrition_data_per')) = '100ml' then 'ml'
      when v_is_volume and v_is_liquid then 'ml'
      else 'g'
    end;
    v_serving := app.off_quantity_amount(
      p -> 'serving_quantity',
      coalesce(nullif(btrim(p ->> 'serving_quantity_unit'), ''), v_basis),
      v_basis
    );
    v_package := app.off_package_amount(
      p -> 'product_quantity',
      p ->> 'product_quantity_unit',
      v_raw_quantity,
      v_basis
    );
    v_result := jsonb_build_object(
      'barcode', v_code,
      'brand', left(nullif(btrim(split_part(p ->> 'brands', ',', 1)), ''), 100),
      'quantity', v_quantity,
      'basis', v_basis,
      'completeness', app.off_number(p -> 'completeness', 1),
      'name_de', v_de,
      'name_en', v_en,
      'serving', v_serving,
      'package', v_package,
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
    -- Missing and invalid fields disappear during normalisation. Explicit zeroes remain.
    if v_result -> 'nutrients' = '{}'::jsonb then
      return null;
    end if;
    return v_result;
  end
  $$;

reset role;

-- Only shared catalog data. Child translations, servings and nutrient rows cascade.
-- Wait for in-flight catalog writes and block new ones until commit, so each delete below takes its snapshot after
-- any concurrent barcode lookup has committed its nutrients. A `do` block, because some migration runners execute
-- statements outside an explicit transaction, where a bare `lock table` fails (25P01).
do $$
begin
  lock table app.off_products, app.off_nutrients, app.bls_foods, app.bls_nutrients in share row exclusive mode;
  delete from app.off_products p where not exists (
    select 1 from app.off_nutrients n where n.barcode = p.barcode and n.values <> '{}'::jsonb
  );
  delete from app.bls_foods f where not exists (
    select 1 from app.bls_nutrients n where n.bls_code = f.code and n.values <> '{}'::jsonb
  );
end
$$;
