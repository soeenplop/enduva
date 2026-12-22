-- The runner builds activity_streams_activity_user_idx concurrently before this transaction.
set local lock_timeout = '2s';
alter table app.activity_streams add constraint activity_streams_activity_user_idx unique using index activity_streams_activity_user_idx;
CREATE TABLE "app"."activity_best_efforts" (
	"activity_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"level" smallint NOT NULL,
	"bucket" bigint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"sport" text NOT NULL,
	"distance_m" double precision NOT NULL,
	"elapsed_s" double precision NOT NULL,
	CONSTRAINT "activity_best_efforts_activity_id_distance_m_level_pk" PRIMARY KEY("activity_id","distance_m","level"),
	CONSTRAINT "activity_best_efforts_distance_check" CHECK ("app"."activity_best_efforts"."distance_m" > 0),
	CONSTRAINT "activity_best_efforts_elapsed_check" CHECK ("app"."activity_best_efforts"."elapsed_s" > 0)
);
--> statement-breakpoint
ALTER TABLE "app"."activity_best_efforts" ADD CONSTRAINT "activity_best_efforts_stream_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activity_streams"("activity_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_best_efforts_lookup_idx" ON "app"."activity_best_efforts" USING btree ("user_id","sport","distance_m","level","bucket","elapsed_s","started_at");
alter table app.activity_best_efforts enable row level security;
alter table app.activity_best_efforts force row level security;
create policy own_rows on app.activity_best_efforts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
grant select, delete, insert (activity_id, user_id, sport, distance_m, elapsed_s, started_at, level, bucket)
  on app.activity_best_efforts to enduva_api, enduva_worker;

-- Signed microseconds since PostgreSQL's epoch, including the two infinity sentinels.
create function app.effort_key(timestamptz) returns bigint
  language sql immutable strict parallel safe set search_path = pg_catalog, pg_temp as $$
  select case $1 when 'infinity' then 9223372036854775807
                 when '-infinity' then '-9223372036854775808'::bigint
                 else ((extract(epoch from $1) - 946684800) * 1000000)::bigint end
$$;

-- Serialize the two source triggers and the online backfill per activity. Under READ COMMITTED the
-- queries after the lock see the preceding writer's commit, even if the outer statement started earlier.
create function app.refresh_activity_efforts(target uuid) returns void
  language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(target::text, 525));
  delete from app.activity_best_efforts where activity_id = target;
  insert into app.activity_best_efforts
    (activity_id, user_id, sport, started_at, distance_m, elapsed_s, level, bucket)
  select a.id, a.user_id, a.sport, a.started_at, e.distance_m, e.elapsed_s, n,
         app.effort_key(a.started_at) >> (4 * n)
  from app.activities a join app.activity_streams s on s.activity_id = a.id and s.user_id = a.user_id
  cross join lateral (
    select (b->>'distanceM')::float8 as distance_m, min((b->>'elapsedS')::float8) as elapsed_s
    from jsonb_array_elements(s.best_efforts) b
    where case when jsonb_typeof(b->'distanceM') = 'number' and jsonb_typeof(b->'elapsedS') = 'number'
               then (b->>'distanceM')::float8 > 0 and (b->>'elapsedS')::float8 > 0 else false end
    group by 1
  ) e
  cross join generate_series(0, 15) n
  where a.id = target and a.deleted_at is null;
end
$$;

create function app.sync_activity_efforts() returns trigger
  language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if tg_table_name = 'activities' then
    perform app.refresh_activity_efforts(new.id);
  else
    perform app.refresh_activity_efforts(new.activity_id);
  end if;
  return null;
end
$$;
revoke all on function app.sync_activity_efforts(), app.refresh_activity_efforts(uuid), app.effort_key(timestamptz) from public;
grant execute on function app.refresh_activity_efforts(uuid), app.effort_key(timestamptz) to enduva_api, enduva_worker;

create trigger sync_best_efforts after insert or update of best_efforts on app.activity_streams
  for each row execute function app.sync_activity_efforts();
create trigger sync_best_efforts after update of sport, started_at, deleted_at on app.activities
  for each row when (old.sport is distinct from new.sport or old.started_at is distinct from new.started_at
                     or old.deleted_at is distinct from new.deleted_at)
  execute function app.sync_activity_efforts();

-- Temporary access for the migrator's cross-tenant batches, revoked by the next migration.
grant select, insert, delete on app.activity_best_efforts to enduva_definer;
grant execute on function app.refresh_activity_efforts(uuid), app.effort_key(timestamptz) to enduva_definer;
