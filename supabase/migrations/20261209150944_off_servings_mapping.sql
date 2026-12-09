-- Open Food Facts (task 3.2, #534): derive both `portion` and `package` servings in the product's nutrient basis
-- (`g` or `ml`). Hand-written.
--
--   * `portion`: from `serving_quantity` + `serving_quantity_unit` (defaulting an omitted/blank unit to `basis`),
--     converted within the basis's unit family (`kg -> g`, `l/cl/dl -> ml`), accepted when in (0, 5000] and >= 0.01
--     after rounding to 2 decimals. Mismatched units (e.g. g on an ml basis, or ml on a g basis) are dropped.
--   * `package`: from `product_quantity` + `product_quantity_unit` when the unit matches `basis`'s family; otherwise
--     parsed from `quantity` text (e.g. `"500 ml (290 g)"` -> 290 g on a g basis, `"1,5 l"` -> 1500 ml on an ml basis)
--     only when an unambiguous figure in `basis`'s unit family is present within (0, 5000]. Volume-only packages on a
--     gram basis (e.g. `"500 ml"` ice cream without a gram weight) get no `package` serving.
--
-- Existing OFF products are marked stale so cached products refresh with `portion` and `package` servings on their
-- next barcode lookup (and the next import rewrites imported ones). Diary entries keep their logged snapshot.
set role enduva_owner;

-- Multiplier to convert `p_unit` into `p_basis` ('g' or 'ml'), or null when the unit does not belong to `p_basis`.
create or replace function app.off_unit_factor(p_basis text, p_unit text) returns numeric
  language sql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
    select case
      when p_basis = 'g' then
        case lower(btrim(p_unit))
          when 'g' then 1::numeric
          when 'gr' then 1::numeric
          when 'gram' then 1::numeric
          when 'grams' then 1::numeric
          when 'gramm' then 1::numeric
          when 'kg' then 1000::numeric
          when 'kilogram' then 1000::numeric
          when 'kilograms' then 1000::numeric
          when 'kilogramm' then 1000::numeric
        end
      when p_basis = 'ml' then
        case lower(btrim(p_unit))
          when 'ml' then 1::numeric
          when 'milliliter' then 1::numeric
          when 'millilitre' then 1::numeric
          when 'milliliters' then 1::numeric
          when 'millilitres' then 1::numeric
          when 'cl' then 10::numeric
          when 'dl' then 100::numeric
          when 'l' then 1000::numeric
          when 'liter' then 1000::numeric
          when 'litre' then 1000::numeric
          when 'liters' then 1000::numeric
          when 'litres' then 1000::numeric
        end
    end
  $$;

-- Structured OFF quantity (`p_value`, `p_unit`) converted into `p_basis` ('g' or 'ml'), rounded to 2 decimals, in
-- [0.01, 5000], else null.
create or replace function app.off_quantity_amount(p_value jsonb, p_unit text, p_basis text) returns float8
  language sql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
    select scaled::float8
    from (
      select round((app.off_number(p_value, (5000 / f)::float8)::numeric * f), 2) as scaled
      from (select app.off_unit_factor(p_basis, p_unit) as f) u
      where f is not null
    ) s
    where scaled >= 0.01 and scaled <= 5000
  $$;

-- Unambiguous package quantity in `p_basis`'s unit family parsed from free-text `quantity` using a strict allowlist:
--   1. A single quantity in `p_basis`'s family (e.g. "400 g e", "1,5 l", "0.5 kg"), or
--   2. A dual mass+volume pair (e.g. "500 ml (290 g)", "290 g (500 ml)", "500 ml / 290 g"), taking `p_basis`'s side.
-- Rounded to 2 decimals, in [0.01, 5000], else null. Any other syntax (ranges with any dash/hyphen, fractions with any
-- slash, prose/parenthesized multipacks, drained weights, etc.) is rejected.
create or replace function app.off_parse_quantity(p_text text, p_basis text) returns float8
  language plpgsql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_num text := '([0-9]{1,6}(?:[.,][0-9]{1,6})?)';
    v_g text := '(kilograms?|kilogramm|kg|grams?|gramm|gr|g)';
    v_ml text := '(milliliters?|millilitres?|ml|cl|dl|liters?|litres?|l)';
    v_basis_unit text := case p_basis when 'g' then v_g when 'ml' then v_ml end;
    v_other_unit text := case p_basis when 'g' then v_ml when 'ml' then v_g end;
    v_m text[];
    v_raw_num text;
    v_raw_unit text;
    v_scaled numeric;
  begin
    if p_text is null or v_basis_unit is null then
      return null;
    end if;
    -- Single quantity in the basis unit family (e.g. "400 g e", "500 g ℮", "1,5 l", "0.5 kg").
    v_m := regexp_match(
      p_text,
      '^\s*(?:[e℮]\.?\s+)?' || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?\s*$',
      'i'
    );
    if v_m is not null then
      v_raw_num := v_m[1];
      v_raw_unit := v_m[2];
    else
      -- Dual mass+volume label with the other family first (e.g. "500 ml (290 g)", "500 ml / 290 g").
      v_m := regexp_match(
        p_text,
        '^\s*(?:[e℮]\.?\s+)?' || v_num || '\s*' || v_other_unit || '(?:\s*[e℮]\.?)?\s*(?:\(\s*'
          || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?\s*\)|[,/]\s*'
          || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?)\s*$',
        'i'
      );
      if v_m is not null then
        v_raw_num := coalesce(v_m[3], v_m[5]);
        v_raw_unit := coalesce(v_m[4], v_m[6]);
      else
        -- Dual mass+volume label with the basis family first (e.g. "290 g (500 ml)", "290 g / 500 ml").
        v_m := regexp_match(
          p_text,
          '^\s*(?:[e℮]\.?\s+)?' || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?\s*(?:\(\s*'
            || v_num || '\s*' || v_other_unit || '(?:\s*[e℮]\.?)?\s*\)|[,/]\s*'
            || v_num || '\s*' || v_other_unit || '(?:\s*[e℮]\.?)?)\s*$',
          'i'
        );
        if v_m is not null then
          v_raw_num := v_m[1];
          v_raw_unit := v_m[2];
        end if;
      end if;
    end if;
    if v_raw_num is null or v_raw_unit is null then
      return null;
    end if;
    v_scaled := replace(v_raw_num, ',', '.')::numeric * app.off_unit_factor(p_basis, v_raw_unit);
    if v_scaled > 0 and v_scaled <= 5000 and round(v_scaled, 2) >= 0.01 then
      return round(v_scaled, 2)::float8;
    end if;
    return null;
  end
  $$;

-- Package quantity in `p_basis` ('g' or 'ml'), validating free-text `quantity` with a strict allowlist before
-- accepting either structured `product_quantity` or the text fallback. Open Food Facts derives `product_quantity`
-- from `quantity` and can fall back to the first `<number> <unit>` on ambiguous labels (e.g. "4 x (125 g)",
-- "4 Stück à 125 g", "500‑600 g", "1⁄2 l"), so any label containing digits or fractions that does not match an
-- explicit unambiguous form is rejected in both paths. Normalized multipack totals (`N x M <unit>` matching
-- `product_quantity`, e.g. "4 x 125 g" -> 500 g, "6 x 330 ml" -> 1980 ml) are accepted.
create or replace function app.off_package_amount(
  p_value jsonb,
  p_unit text,
  p_text text,
  p_basis text
) returns float8
  language plpgsql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_struct float8 := app.off_quantity_amount(p_value, p_unit, p_basis);
    v_num text := '([0-9]{1,6}(?:[.,][0-9]{1,6})?)';
    v_basis_unit text := case p_basis
      when 'g' then '(kilograms?|kilogramm|kg|grams?|gramm|gr|g)'
      when 'ml' then '(milliliters?|millilitres?|ml|cl|dl|liters?|litres?|l)'
    end;
    v_parsed float8;
    v_m text[];
    v_expected numeric;
    v_explicit_total numeric;
  begin
    if v_basis_unit is null then
      return null;
    end if;
    -- Absent or non-numeric label (e.g. null, "", "approx. bag"): accept valid structured quantity.
    if p_text is null or btrim(p_text) = ''
      or p_text !~ '[0-9[:digit:]¹²³⁴⁵⁶⁷⁸⁹⁰¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]'
    then
      return v_struct;
    end if;

    -- Single or dual-unit label matching the strict allowlist (e.g. "400 g e", "500 ml (290 g)").
    v_parsed := app.off_parse_quantity(p_text, p_basis);
    if v_parsed is not null then
      if v_struct is not null and abs(v_struct::numeric - v_parsed::numeric) > 0.01 then
        return null;
      end if;
      return coalesce(v_struct, v_parsed);
    end if;

    -- Clean multipack label (`N x M <unit>`, optionally followed by matching `(<total>)` or `= <total>`):
    -- accept structured `product_quantity` only when it equals `N * M` in `p_basis`.
    if v_struct is not null then
      v_m := regexp_match(
        p_text,
        '^\s*([1-9][0-9]{0,2})\s*[x×*]\s*' || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?'
          || '(?:\s*(?:\(\s*' || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?\s*\)|=\s*'
          || v_num || '\s*' || v_basis_unit || '(?:\s*[e℮]\.?)?))?\s*$',
        'i'
      );
      if v_m is not null then
        v_expected := round(
          v_m[1]::numeric * replace(v_m[2], ',', '.')::numeric * app.off_unit_factor(p_basis, v_m[3]),
          2
        );
        if v_expected >= 0.01 and v_expected <= 5000 and abs(v_struct::numeric - v_expected) <= 0.01 then
          if coalesce(v_m[4], v_m[6]) is not null then
            v_explicit_total := round(
              replace(coalesce(v_m[4], v_m[6]), ',', '.')::numeric
                * app.off_unit_factor(p_basis, coalesce(v_m[5], v_m[7])),
              2
            );
            if abs(v_explicit_total - v_expected) > 0.01 then
              return null;
            end if;
          end if;
          return v_struct;
        end if;
      end if;
    end if;

    return null;
  end
  $$;

revoke all on function app.off_unit_factor(text, text) from public;
revoke all on function app.off_quantity_amount(jsonb, text, text) from public;
revoke all on function app.off_parse_quantity(text, text) from public;
revoke all on function app.off_package_amount(jsonb, text, text, text) from public;

create or replace function app.off_normalise(p jsonb) returns jsonb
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
    return jsonb_build_object(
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
  end
  $$;

create or replace function app.off_write(p_products jsonb, p_mode text) returns integer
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
    select r.barcode, s.unit, round(s.amount::numeric, 2)
    from jsonb_to_recordset(v_rows) r(barcode text, serving float8, package float8)
    cross join lateral (values ('portion', r.serving), ('package', r.package)) s(unit, amount)
    where s.amount >= 0.01 and s.amount <= 5000;

    if p_mode = 'import' then
      update app.off_products o set imported_at = now()
      from jsonb_to_recordset(v_all) r(barcode text)
      where o.barcode = r.barcode;
    end if;

    return jsonb_array_length(v_rows);
  end
  $$;

update app.off_products set synced_at = 'epoch';

reset role;
