-- Add the column and backfill existing translations before requiring it on every write.
set role enduva_owner;
ALTER TABLE "app"."off_translations" ADD COLUMN "search_compact" text;
UPDATE app.off_translations SET search_compact = app.food_search_compact(search_key);
ALTER TABLE "app"."off_translations" ALTER COLUMN "search_compact" SET NOT NULL;
CREATE INDEX "off_translations_search_compact_trgm_idx" ON "app"."off_translations" USING gin (search_compact extensions.gin_trgm_ops);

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
    insert into app.off_translations (barcode, locale, name, search_key, search_compact)
    select r.barcode, l.locale, l.name, k.key, app.food_search_compact(k.key)
    from jsonb_to_recordset(v_rows) r(barcode text, brand text, name_de text, name_en text)
    cross join lateral (values ('de', r.name_de), ('en', r.name_en)) l(locale, name)
    cross join lateral (select left(app.food_search_key(l.name || coalesce(' ' || r.brand, '')), 400) as key) k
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

reset role;
