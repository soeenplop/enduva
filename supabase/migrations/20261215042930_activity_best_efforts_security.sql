-- Best efforts per row (#525): ownership, RLS, grants and the triggers that keep app.activity_best_efforts in step
-- with app.activity_streams.best_efforts and app.activities.sport, then the backfill. The AI context reads a sport's
-- record over a distance from it with one index lookup. Not synced and not exported: it repeats the stream rows' best
-- efforts, which are. The account deletion and the activity purge remove it through the cascades. Hand-written.

alter table app.activity_best_efforts owner to enduva_owner;
alter table app.activity_best_efforts enable row level security;
alter table app.activity_best_efforts force row level security;
create policy own_rows on app.activity_best_efforts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The triggers run as the writing role: the API and the file-import worker write streams, only the API changes an
-- activity's sport.
grant select, insert (activity_id, user_id, sport, distance_m, elapsed_s), delete
  on app.activity_best_efforts to enduva_api, enduva_worker;
grant update (sport) on app.activity_best_efforts to enduva_api;

set role enduva_owner;

-- A stream write replaces its activity's rows: one per distance, the fastest if a distance repeats. Entries that
-- aren't a positive `distanceM` and `elapsedS` are left out, as the readers always did.
create function app.sync_activity_best_efforts() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  delete from app.activity_best_efforts e where e.activity_id operator(pg_catalog.=) new.activity_id;
  if pg_catalog.jsonb_typeof(new.best_efforts) operator(pg_catalog.=) 'array' then
    insert into app.activity_best_efforts (activity_id, user_id, sport, distance_m, elapsed_s)
    select new.activity_id, new.user_id, a.sport, x.distance_m, pg_catalog.min(x.elapsed_s)
    from app.activities a,
         lateral (
           select (b.value operator(pg_catalog.->>) 'distanceM')::pg_catalog.float8 as distance_m,
                  (b.value operator(pg_catalog.->>) 'elapsedS')::pg_catalog.float8 as elapsed_s
           from pg_catalog.jsonb_array_elements(new.best_efforts) b
           where pg_catalog.jsonb_typeof(b.value operator(pg_catalog.->) 'distanceM') operator(pg_catalog.=) 'number'
             and pg_catalog.jsonb_typeof(b.value operator(pg_catalog.->) 'elapsedS') operator(pg_catalog.=) 'number'
         ) x
    where a.id operator(pg_catalog.=) new.activity_id
      and x.distance_m operator(pg_catalog.>) 0 and x.elapsed_s operator(pg_catalog.>) 0
    group by a.sport, x.distance_m;
  end if;
  return null;
end
$$;

revoke all on function app.sync_activity_best_efforts() from public;

create function app.copy_activity_sport_to_best_efforts() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  update app.activity_best_efforts e set sport = new.sport where e.activity_id operator(pg_catalog.=) new.id;
  return null;
end
$$;

revoke all on function app.copy_activity_sport_to_best_efforts() from public;

reset role;

create trigger sync_best_efforts after insert or update of best_efforts on app.activity_streams
  for each row execute function app.sync_activity_best_efforts();

create trigger copy_sport_to_best_efforts after update of sport on app.activities
  for each row when (old.sport is distinct from new.sport)
  execute function app.copy_activity_sport_to_best_efforts();

-- Backfill from the stored best efforts (legacy streams without them stay out, as they did in the AI context).
insert into app.activity_best_efforts (activity_id, user_id, sport, distance_m, elapsed_s)
select s.activity_id, s.user_id, a.sport, x.distance_m, min(x.elapsed_s)
from app.activity_streams s
  join app.activities a on a.id = s.activity_id,
  lateral (
    select (b.value ->> 'distanceM')::float8 as distance_m, (b.value ->> 'elapsedS')::float8 as elapsed_s
    from jsonb_array_elements(s.best_efforts) b
    where jsonb_typeof(b.value -> 'distanceM') = 'number' and jsonb_typeof(b.value -> 'elapsedS') = 'number'
  ) x
where jsonb_typeof(s.best_efforts) = 'array' and x.distance_m > 0 and x.elapsed_s > 0
group by s.activity_id, s.user_id, a.sport, x.distance_m;
