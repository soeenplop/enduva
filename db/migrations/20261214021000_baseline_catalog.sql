-- The food catalog (tasks 3.1, 3.2; ADR-0010): schema `catalog`, owned by catalog_owner. Tables by drizzle-kit, the rest
-- hand-written. Each dataset keeps its own tables and licence: BLS 4.0 (`bls_*`) and Open Food Facts (`off_*`). Custom
-- foods are user data and live in `app`.

set role catalog_owner;

-- Tables (drizzle-kit) -----------------------------------------------------------------------------------------------

CREATE TABLE "catalog"."bls_foods" (
	"code" text PRIMARY KEY NOT NULL,
	"note" text,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bls_foods_code_check" CHECK ("catalog"."bls_foods"."code" ~ '^[A-Z][0-9A-Z]{6}$'),
	CONSTRAINT "bls_foods_note_check" CHECK (length("catalog"."bls_foods"."note") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "catalog"."bls_nutrients" (
	"bls_code" text PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	"qualifiers" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "bls_nutrients_shape_check" CHECK (jsonb_typeof("catalog"."bls_nutrients"."values") = 'object' and jsonb_typeof("catalog"."bls_nutrients"."qualifiers") = 'object')
);
--> statement-breakpoint
CREATE TABLE "catalog"."bls_servings" (
	"bls_code" text NOT NULL,
	"unit" text NOT NULL,
	"grams" numeric(7, 2) NOT NULL,
	CONSTRAINT "bls_servings_bls_code_unit_pk" PRIMARY KEY("bls_code","unit"),
	CONSTRAINT "bls_servings_unit_check" CHECK ("catalog"."bls_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package')),
	CONSTRAINT "bls_servings_grams_check" CHECK ("catalog"."bls_servings"."grams" > 0 and "catalog"."bls_servings"."grams" <= 5000)
);
--> statement-breakpoint
CREATE TABLE "catalog"."bls_translations" (
	"bls_code" text NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "bls_translations_bls_code_locale_pk" PRIMARY KEY("bls_code","locale"),
	CONSTRAINT "bls_translations_locale_check" CHECK ("catalog"."bls_translations"."locale" in ('de', 'en')),
	CONSTRAINT "bls_translations_name_check" CHECK (length(btrim("catalog"."bls_translations"."name")) between 1 and 200 and length("catalog"."bls_translations"."name") <= 200),
	CONSTRAINT "bls_translations_aliases_check" CHECK (cardinality("catalog"."bls_translations"."aliases") <= 10)
);
--> statement-breakpoint
CREATE TABLE "catalog"."off_nutrients" (
	"barcode" text PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	CONSTRAINT "off_nutrients_shape_check" CHECK (jsonb_typeof("catalog"."off_nutrients"."values") = 'object')
);
--> statement-breakpoint
CREATE TABLE "catalog"."off_products" (
	"barcode" text PRIMARY KEY NOT NULL,
	"brand" text,
	"quantity" text,
	"basis" text NOT NULL,
	"completeness" real,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone,
	"imported_at" timestamp with time zone,
	"looked_up_at" timestamp with time zone,
	"display" jsonb,
	CONSTRAINT "off_products_barcode_check" CHECK ("catalog"."off_products"."barcode" ~ '^[0-9]{8,14}$'),
	CONSTRAINT "off_products_brand_check" CHECK (length("catalog"."off_products"."brand") between 1 and 100),
	CONSTRAINT "off_products_quantity_check" CHECK (length("catalog"."off_products"."quantity") between 1 and 100),
	CONSTRAINT "off_products_basis_check" CHECK ("catalog"."off_products"."basis" in ('g', 'ml')),
	CONSTRAINT "off_products_completeness_check" CHECK ("catalog"."off_products"."completeness" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "catalog"."off_servings" (
	"barcode" text NOT NULL,
	"unit" text NOT NULL,
	"grams" numeric(7, 2) NOT NULL,
	CONSTRAINT "off_servings_barcode_unit_pk" PRIMARY KEY("barcode","unit"),
	CONSTRAINT "off_servings_unit_check" CHECK ("catalog"."off_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package')),
	CONSTRAINT "off_servings_grams_check" CHECK ("catalog"."off_servings"."grams" > 0 and "catalog"."off_servings"."grams" <= 5000)
);
--> statement-breakpoint
CREATE TABLE "catalog"."sync_state" (
	"singleton" boolean PRIMARY KEY NOT NULL,
	"through_epoch" bigint NOT NULL,
	"full_month" text NOT NULL,
	CONSTRAINT "sync_state_singleton_check" CHECK ("catalog"."sync_state"."singleton")
);
--> statement-breakpoint
CREATE TABLE "catalog"."off_translations" (
	"barcode" text NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"search_key" text NOT NULL,
	"search_compact" text NOT NULL,
	CONSTRAINT "off_translations_barcode_locale_pk" PRIMARY KEY("barcode","locale"),
	CONSTRAINT "off_translations_locale_check" CHECK ("catalog"."off_translations"."locale" in ('de', 'en')),
	CONSTRAINT "off_translations_name_check" CHECK (length(btrim("catalog"."off_translations"."name")) between 1 and 200 and length("catalog"."off_translations"."name") <= 200),
	CONSTRAINT "off_translations_search_key_check" CHECK (length("catalog"."off_translations"."search_key") <= 400)
);
--> statement-breakpoint
ALTER TABLE "catalog"."bls_nutrients" ADD CONSTRAINT "bls_nutrients_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "catalog"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog"."bls_servings" ADD CONSTRAINT "bls_servings_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "catalog"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog"."bls_translations" ADD CONSTRAINT "bls_translations_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "catalog"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog"."off_nutrients" ADD CONSTRAINT "off_nutrients_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "catalog"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog"."off_servings" ADD CONSTRAINT "off_servings_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "catalog"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog"."off_translations" ADD CONSTRAINT "off_translations_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "catalog"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "bls_translations_name_trgm_idx" ON "catalog"."bls_translations" USING gin (lower(name) extensions.gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "off_translations_search_key_trgm_idx" ON "catalog"."off_translations" USING gin (search_key extensions.gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "off_translations_search_compact_trgm_idx" ON "catalog"."off_translations" USING gin (search_compact extensions.gin_trgm_ops);

-- Access -------------------------------------------------------------------------------------------------------------
--
-- The datasets are global and not personal data. The API reads all of them; the worker only those its food matching
-- searches (#407: no `bls_foods`, `bls_servings` or `off_servings`). Nobody writes the Open Food Facts tables but the
-- functions below, which run as catalog_owner (forced RLS binds the owner too, hence its `write_dataset` policies).
--
-- `food_catalog_app` is the login of the import jobs (packages/db/scripts/import-*.mjs, sync-catalog.mjs). It has
-- privileges in this schema only: it replaces the BLS dataset, writes OFF products through
-- catalog.off_import_products(), and drops the products a full OFF import no longer keeps.

alter table catalog.bls_foods enable row level security;
alter table catalog.bls_foods force row level security;
create policy read_dataset on catalog.bls_foods for select to enduva_api, food_catalog_app using (true);
create policy write_dataset on catalog.bls_foods for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select on catalog.bls_foods to enduva_api, food_catalog_app;
grant insert, update, delete on catalog.bls_foods to food_catalog_app;

alter table catalog.bls_nutrients enable row level security;
alter table catalog.bls_nutrients force row level security;
create policy read_dataset on catalog.bls_nutrients for select to enduva_api, enduva_worker, food_catalog_app using (true);
create policy write_dataset on catalog.bls_nutrients for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select on catalog.bls_nutrients to enduva_api, enduva_worker, food_catalog_app;
grant insert, update, delete on catalog.bls_nutrients to food_catalog_app;

alter table catalog.bls_translations enable row level security;
alter table catalog.bls_translations force row level security;
create policy read_dataset on catalog.bls_translations for select to enduva_api, enduva_worker, food_catalog_app using (true);
create policy write_dataset on catalog.bls_translations for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select on catalog.bls_translations to enduva_api, enduva_worker, food_catalog_app;
grant insert, update, delete on catalog.bls_translations to food_catalog_app;

alter table catalog.bls_servings enable row level security;
alter table catalog.bls_servings force row level security;
create policy read_dataset on catalog.bls_servings for select to enduva_api, food_catalog_app using (true);
create policy write_dataset on catalog.bls_servings for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select on catalog.bls_servings to enduva_api, food_catalog_app;
grant insert, update, delete on catalog.bls_servings to food_catalog_app;

alter table catalog.off_products enable row level security;
alter table catalog.off_products force row level security;
create policy read_dataset on catalog.off_products for select to enduva_api, enduva_worker, food_catalog_app using (true);
create policy write_dataset on catalog.off_products for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select on catalog.off_products to enduva_api, enduva_worker, food_catalog_app;
grant update (imported_at), delete on catalog.off_products to food_catalog_app;

alter table catalog.off_nutrients enable row level security;
alter table catalog.off_nutrients force row level security;
create policy read_dataset on catalog.off_nutrients for select to enduva_api, enduva_worker, food_catalog_app using (true);
create policy write_dataset on catalog.off_nutrients for all to catalog_owner using (true) with check (true);
grant select on catalog.off_nutrients to enduva_api, enduva_worker, food_catalog_app;

alter table catalog.off_translations enable row level security;
alter table catalog.off_translations force row level security;
create policy read_dataset on catalog.off_translations for select to enduva_api, enduva_worker, food_catalog_app using (true);
create policy write_dataset on catalog.off_translations for all to catalog_owner using (true) with check (true);
grant select on catalog.off_translations to enduva_api, enduva_worker, food_catalog_app;

alter table catalog.off_servings enable row level security;
alter table catalog.off_servings force row level security;
create policy read_dataset on catalog.off_servings for select to enduva_api, food_catalog_app using (true);
create policy write_dataset on catalog.off_servings for all to catalog_owner using (true) with check (true);
grant select on catalog.off_servings to enduva_api, food_catalog_app;

-- The scheduled sync's cursor, written in the same transaction as the OFF file it records.
alter table catalog.sync_state enable row level security;
alter table catalog.sync_state force row level security;
create policy sync_cursor on catalog.sync_state for all to catalog_owner, food_catalog_app using (true) with check (true);
grant select, insert, update on catalog.sync_state to food_catalog_app;

-- Search keys --------------------------------------------------------------------------------------------------------

-- The search key of a food name, lowercase and without accents ("Käse" → "kase").
-- unaccent() is only STABLE (its dictionary could change), so it can't be indexed directly; this wrapper
-- names the dictionary explicitly and is declared IMMUTABLE, the usual way to index unaccented text. The OFF dataset
-- stores the key per name (catalog.off_translations.search_key) and indexes it with pg_trgm, as it is far larger than
-- BLS.
create function catalog.food_search_key(p_text text) returns text
  language sql
  immutable
  parallel safe
  strict
  return pg_catalog.lower(extensions.unaccent('extensions.unaccent'::regdictionary, p_text));

revoke all on function catalog.food_search_key(text) from public;
grant execute on function catalog.food_search_key(text) to enduva_api, enduva_worker;

-- Match closed compounds against names with a space or hyphen.
create function catalog.food_search_compact(p_text text) returns text
  language sql
  immutable
  parallel safe
  strict
  return pg_catalog.regexp_replace(catalog.food_search_key(p_text) collate "C", '[^a-z0-9]+', '', 'g');

revoke all on function catalog.food_search_compact(text) from public;
grant execute on function catalog.food_search_compact(text) to enduva_api, enduva_worker;

-- Writing Open Food Facts products (task 3.2) --------------------------------------------------------------------------
--
-- Products are written only through catalog.off_upsert_products(), which the API calls to cache a barcode
-- lookup, and catalog.off_import_products(), which the DACH importer (packages/db/scripts/import-off.mjs, as
-- food_catalog_app) calls for a dump or delta file. Both are SECURITY DEFINER as catalog_owner and write through
-- catalog.off_write(), so every path normalises and guards the same way.
--
-- The normalisation below is how we adapt OFF data (ODbL 4.6: this file and the importer are the published method of
-- making the alterations, linked from the data-sources page):
--   * barcode: digits only; 9 to 12 digits are zero-padded to EAN-13 (UPC-A), as OFF stores them;
--   * names: `product_name_de`/`_en`, else `product_name` for the product's own language (de or en), else
--     `product_name` as the English name; whitespace collapsed and trimmed (a blank name counts as missing), at most
--     200 characters;
--   * brand: the first of `brands`; quantity as printed;
--   * basis (#534): `ml` when `nutrition_data_per = '100ml'`, or when a product is both sold by volume and tagged in a
--     liquid category (beverages, oils, vinegars, soy sauces, liquid seasonings, soups, broths, syrups); everything else
--     is `g`, including ice cream in ml tubs, whose label is per 100 g. Legacy OFF records use `100g` (or omit it) even
--     for liquids whose normalised `*_100g` nutriments are per 100 ml, hence the categories;
--   * nutrients per 100 g/ml (`<name>_100g`): a value that is no number or out of range is dropped (missing, never
--     0); energy in kcal is derived from kJ (÷ 4.184) when only kJ is given, and the other way round; alcohol, which
--     OFF gives in % vol, is converted to g (× 0.789); nothing for products marked "no nutrition data";
--   * `portion`: from `serving_quantity` + `serving_quantity_unit` (defaulting an omitted/blank unit to `basis`),
--     converted within the basis's unit family (`kg -> g`, `l/cl/dl -> ml`), accepted when in (0, 5000] and >= 0.01
--     after rounding to 2 decimals. Mismatched units (e.g. g on an ml basis, or ml on a g basis) are dropped.
--   * `package`: from `product_quantity` + `product_quantity_unit` when the unit matches `basis`'s family; otherwise
--     parsed from `quantity` text (e.g. `"500 ml (290 g)"` -> 290 g on a g basis, `"1,5 l"` -> 1500 ml on an ml basis)
--     only when an unambiguous figure in `basis`'s unit family is present within (0, 5000]. Volume-only packages on a
--     gram basis (e.g. `"500 ml"` ice cream without a gram weight) get no `package` serving;
--   * version: `last_modified_t` is kept; a product older than the stored version of its barcode is not written, nor
--     one without a version over a dated one.

-- A number in [0, max] from an OFF value (a JSON number, or a string such as "12,5"), else null. Rounded to 6 decimals
-- before the cast, so a tiny value such as 1e-400 becomes 0 instead of underflowing float8 or real.
create function catalog.off_number(p_value jsonb, p_max float8) returns float8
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

-- Multiplier to convert `p_unit` into `p_basis` ('g' or 'ml'), or null when the unit does not belong to `p_basis`.
create function catalog.off_unit_factor(p_basis text, p_unit text) returns numeric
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
create function catalog.off_quantity_amount(p_value jsonb, p_unit text, p_basis text) returns float8
  language sql
  immutable
  parallel safe
  set search_path = pg_catalog, pg_temp
  as $$
    select scaled::float8
    from (
      select round((catalog.off_number(p_value, (5000 / f)::float8)::numeric * f), 2) as scaled
      from (select catalog.off_unit_factor(p_basis, p_unit) as f) u
      where f is not null
    ) s
    where scaled >= 0.01 and scaled <= 5000
  $$;

-- Unambiguous package quantity in `p_basis`'s unit family parsed from free-text `quantity` using a strict allowlist:
--   1. A single quantity in `p_basis`'s family (e.g. "400 g e", "1,5 l", "0.5 kg"), or
--   2. A dual mass+volume pair (e.g. "500 ml (290 g)", "290 g (500 ml)", "500 ml / 290 g"), taking `p_basis`'s side.
-- Rounded to 2 decimals, in [0.01, 5000], else null. Any other syntax (ranges with any dash/hyphen, fractions with any
-- slash, prose/parenthesized multipacks, drained weights, etc.) is rejected.
create function catalog.off_parse_quantity(p_text text, p_basis text) returns float8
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
    v_scaled := replace(v_raw_num, ',', '.')::numeric * catalog.off_unit_factor(p_basis, v_raw_unit);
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
create function catalog.off_package_amount(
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
    v_struct float8 := catalog.off_quantity_amount(p_value, p_unit, p_basis);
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
    v_parsed := catalog.off_parse_quantity(p_text, p_basis);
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
          v_m[1]::numeric * replace(v_m[2], ',', '.')::numeric * catalog.off_unit_factor(p_basis, v_m[3]),
          2
        );
        if v_expected >= 0.01 and v_expected <= 5000 and abs(v_struct::numeric - v_expected) <= 0.01 then
          if coalesce(v_m[4], v_m[6]) is not null then
            v_explicit_total := round(
              replace(coalesce(v_m[4], v_m[6]), ',', '.')::numeric
                * catalog.off_unit_factor(p_basis, coalesce(v_m[5], v_m[7])),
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

revoke all on function catalog.off_unit_factor(text, text) from public;
revoke all on function catalog.off_quantity_amount(jsonb, text, text) from public;
revoke all on function catalog.off_parse_quantity(text, text) from public;
revoke all on function catalog.off_package_amount(jsonb, text, text, text) from public;

-- One OFF product (API or dump JSON) as the row we store, or null if it has no valid barcode or no name.
create function catalog.off_normalise(p jsonb) returns jsonb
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
    v_modified float8 := nullif(catalog.off_number(p -> 'last_modified_t', 9999999999), 0);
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
    v_kcal := catalog.off_number(v_n -> 'energy-kcal_100g', 900);
    v_kj := catalog.off_number(v_n -> 'energy-kj_100g', 3800);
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
    v_serving := catalog.off_quantity_amount(
      p -> 'serving_quantity',
      coalesce(nullif(btrim(p ->> 'serving_quantity_unit'), ''), v_basis),
      v_basis
    );
    v_package := catalog.off_package_amount(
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
      'completeness', catalog.off_number(p -> 'completeness', 1),
      'name_de', v_de,
      'name_en', v_en,
      'serving', v_serving,
      'package', v_package,
      'modified', v_modified,
      'nutrients', jsonb_strip_nulls(jsonb_build_object(
        'energy-kcal', v_kcal,
        'energy-kj', v_kj,
        'proteins', catalog.off_number(v_n -> 'proteins_100g', 100),
        'fat', catalog.off_number(v_n -> 'fat_100g', 100),
        'saturated-fat', catalog.off_number(v_n -> 'saturated-fat_100g', 100),
        'carbohydrates', catalog.off_number(v_n -> 'carbohydrates_100g', 100),
        'sugars', catalog.off_number(v_n -> 'sugars_100g', 100),
        'fiber', catalog.off_number(v_n -> 'fiber_100g', 100),
        'salt', catalog.off_number(v_n -> 'salt_100g', 100),
        'alcohol', round((catalog.off_number(v_n -> 'alcohol_100g', 100) * 0.789)::numeric, 2)::float8
      ))
    );
    -- Missing and invalid fields disappear during normalisation. Explicit zeroes remain.
    if v_result -> 'nutrients' = '{}'::jsonb then
      return null;
    end if;
    return v_result;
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
create function catalog.off_write(p_products jsonb, p_mode text) returns integer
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
      select distinct on (n ->> 'barcode') n || jsonb_build_object('display', e.value -> 'display') as n
      from jsonb_array_elements(p_products) e
      cross join lateral catalog.off_normalise(e.value) n
      where n is not null
      order by n ->> 'barcode', (n ->> 'modified')::float8 desc nulls last
    ) s;
    if p_mode = 'delta' then
      with written as (
        update catalog.off_products o
        set brand = r.brand, quantity = r.quantity, basis = r.basis, completeness = r.completeness, synced_at = now(),
            display = r.display, modified_at = to_timestamp(r.modified)
        from jsonb_to_recordset(v_all)
          r(barcode text, brand text, quantity text, basis text, completeness real, modified float8, display jsonb)
        where o.barcode = r.barcode
          and (o.modified_at is null or to_timestamp(r.modified) >= o.modified_at)
        returning o.barcode
      )
      select coalesce(jsonb_agg(n), '[]') into v_rows
      from jsonb_array_elements(v_all) n
      where n ->> 'barcode' in (select barcode from written);
    else
      with written as (
        insert into catalog.off_products as o (barcode, brand, quantity, basis, completeness, synced_at, modified_at, display)
        select r.barcode, r.brand, r.quantity, r.basis, r.completeness, now(), to_timestamp(r.modified), r.display
        from jsonb_to_recordset(v_all)
          r(barcode text, brand text, quantity text, basis text, completeness real, modified float8, display jsonb)
        on conflict (barcode) do update
          set brand = excluded.brand, quantity = excluded.quantity, basis = excluded.basis,
              completeness = excluded.completeness, synced_at = excluded.synced_at, modified_at = excluded.modified_at, display = excluded.display
          where o.modified_at is null or excluded.modified_at >= o.modified_at
        returning o.barcode
      )
      select coalesce(jsonb_agg(n), '[]') into v_rows
      from jsonb_array_elements(v_all) n
      where n ->> 'barcode' in (select barcode from written);
    end if;

    insert into catalog.off_nutrients (barcode, values)
    select r.barcode, r.nutrients
    from jsonb_to_recordset(v_rows) r(barcode text, nutrients jsonb)
    on conflict (barcode) do update set values = excluded.values;

    delete from catalog.off_translations t
    using jsonb_to_recordset(v_rows) r(barcode text)
    where t.barcode = r.barcode;
    insert into catalog.off_translations (barcode, locale, name, search_key, search_compact)
    select r.barcode, l.locale, l.name, k.key, catalog.food_search_compact(k.key)
    from jsonb_to_recordset(v_rows) r(barcode text, brand text, name_de text, name_en text)
    cross join lateral (values ('de', r.name_de), ('en', r.name_en)) l(locale, name)
    cross join lateral (select left(catalog.food_search_key(l.name || coalesce(' ' || r.brand, '')), 400) as key) k
    where l.name is not null;

    delete from catalog.off_servings s
    using jsonb_to_recordset(v_rows) r(barcode text)
    where s.barcode = r.barcode;
    insert into catalog.off_servings (barcode, unit, grams)
    select r.barcode, s.unit, round(s.amount::numeric, 2)
    from jsonb_to_recordset(v_rows) r(barcode text, serving float8, package float8)
    cross join lateral (values ('portion', r.serving), ('package', r.package)) s(unit, amount)
    where s.amount >= 0.01 and s.amount <= 5000;

    if p_mode = 'import' then
      update catalog.off_products o set imported_at = now()
      from jsonb_to_recordset(v_all) r(barcode text)
      where o.barcode = r.barcode;
    end if;

    return jsonb_array_length(v_rows);
  end
  $$;

-- The API's barcode lookup cache. SECURITY DEFINER as catalog_owner, so enduva_api can cache a lookup without any write
-- grant on the tables, and only in this shape. It stamps `looked_up_at`: after a full import, import-off.mjs only clears
-- `imported_at` of the products it no longer keeps when a lookup fetched them (they stay cached), and deletes the others.
create function catalog.off_upsert_products(p_products jsonb) returns integer
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
  declare
    v_written integer := catalog.off_write(p_products, 'lookup');
  begin
    update catalog.off_products o set looked_up_at = now()
    from jsonb_array_elements(p_products) e
    cross join lateral catalog.off_normalise(e.value) n
    where n is not null and o.barcode = n ->> 'barcode';
    return v_written;
  end
  $$;

-- The DACH importer: `p_delta` false for a full import ('import'), true for a delta file ('delta'). Granted to the
-- import login only. After a full import, the importer deletes the imported products it no longer keeps
-- (`imported_at < now()` in the same transaction).
create function catalog.off_import_products(p_products jsonb, p_delta boolean) returns integer
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  return catalog.off_write(p_products, case when p_delta then 'delta' else 'import' end);

revoke all on function catalog.off_number(jsonb, float8) from public;
revoke all on function catalog.off_normalise(jsonb) from public;
revoke all on function catalog.off_write(jsonb, text) from public;
revoke all on function catalog.off_upsert_products(jsonb) from public;
revoke all on function catalog.off_import_products(jsonb, boolean) from public;
grant execute on function catalog.off_upsert_products(jsonb) to enduva_api;
grant execute on function catalog.off_import_products(jsonb, boolean) to food_catalog_app;
