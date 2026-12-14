-- Sync protocol (ADR-0004, task 1.0a): the sequence allocator, the stamp trigger for synced tables, and ownership,
-- RLS and grants of app.sync_state, app.sync_entities and app.sync_mutations.
--
-- Every write transaction of a user takes one sequence number from app.sync_state and stamps every synced row it
-- writes with it. The row lock on sync_state is held until commit, so a user's sequence numbers become visible in
-- order and a pull can never skip a lower number that commits later. Synced entity tables get the trigger and
-- policies listed in packages/db/README.md → Synced tables.

-- Functions -------------------------------------------------------------------------------------------------------

-- Tombstones and delivery-log rows older than this are purged (90 days, 02-architecture → Offline-first sync). The
-- purge policies below and the worker's purge read it from here.
create function app.sync_retention_cutoff() returns timestamptz
  language sql
  stable
  set search_path = pg_catalog, pg_temp
  as $$ select pg_catalog.now() operator(pg_catalog.-) interval '90 days' $$;

-- The current transaction's sequence number for its user. The first call takes `last_seq + 1`, records the
-- transaction in `seq_xact` and keeps the row locked until commit; later calls of the same transaction find
-- `seq_xact = pg_current_xact_id()`, which only the transaction that wrote it can see while it holds the lock. A
-- rolled-back savepoint takes the update back with it, so the number is allocated again. SECURITY DEFINER, so it is
-- the only writer of `last_seq` and `seq_xact`: the runtime roles have no grant on them. It acts for the claims' user
-- only, the same trusted-caller boundary as withUserTx (ADR-0002).
create function app.sync_begin() returns bigint
  language plpgsql
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  uid pg_catalog.uuid := app.current_user_id();
  xact pg_catalog.int8 := pg_catalog.pg_current_xact_id()::pg_catalog.text::pg_catalog.int8;
  seq pg_catalog.int8;
begin
  if uid is null then
    raise exception 'app.sync_begin needs a user' using errcode = '42501';
  end if;
  select s.last_seq into seq from app.sync_state s
    where s.user_id operator(pg_catalog.=) uid and s.seq_xact operator(pg_catalog.=) xact;
  if found then
    return seq;
  end if;
  insert into app.sync_state as s (user_id, last_seq, seq_xact) values (uid, 1, xact)
    on conflict (user_id) do update
      set last_seq = s.last_seq operator(pg_catalog.+) 1, seq_xact = excluded.seq_xact
    returning s.last_seq into seq;
  return seq;
end
$$;

-- `before insert or update` on every synced table: the database alone sets version, change_seq and the timestamps,
-- so no writer can hide a change from the feed or pick a version. The timestamps are the write's own time
-- (clock_timestamp, not the transaction start), and an update never moves updated_at backwards.
create function app.sync_stamp() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  if new.user_id is distinct from app.current_user_id() then
    raise exception 'a synced row is written by its own user' using errcode = '42501';
  end if;
  new.change_seq := app.sync_begin();
  if tg_op operator(pg_catalog.=) 'INSERT' then
    new.version := 1;
    new.created_at := pg_catalog.clock_timestamp();
    new.updated_at := new.created_at;
  else
    new.version := old.version operator(pg_catalog.+) 1;
    new.created_at := old.created_at;
    new.updated_at := greatest(pg_catalog.clock_timestamp(), old.updated_at);
  end if;
  return new;
end
$$;

-- Sequence numbers only grow, for every role: no update can rewind the feed or the purge mark.
create function app.sync_state_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  if new.last_seq operator(pg_catalog.<) old.last_seq or new.purged_seq operator(pg_catalog.<) old.purged_seq then
    raise exception 'sync sequence numbers only grow' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function app.sync_retention_cutoff(), app.sync_begin(), app.sync_stamp(), app.sync_state_guard()
  from public;
grant execute on function app.sync_retention_cutoff(), app.sync_begin() to enduva_api, enduva_worker;

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.sync_state enable row level security;
alter table app.sync_state force row level security;
create policy own_rows on app.sync_state for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- app.sync_begin() runs as the owner, still for the claims' user only.
create policy allocator on app.sync_state for all to enduva_owner
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger sync_state_guard before update on app.sync_state
  for each row execute function app.sync_state_guard();

-- Filled by migrations only; the API may read which entities exist. Forced RLS binds the owner too and no policy lets it
-- write, so a migration that registers an entity runs `alter table … no force row level security`, inserts, and forces
-- it again.
alter table app.sync_entities enable row level security;
insert into app.sync_entities (name)
values ('activity'), ('vo2max_reading'), ('routine_folder'), ('routine'), ('workout'), ('workout_exercise'),
  ('workout_set'), ('custom_food'), ('diary_entry'), ('water_entry'), ('favourite_food'), ('body_metric'), ('recipe'),
  ('dish');
alter table app.sync_entities force row level security;
create policy read_all on app.sync_entities for select to enduva_api using (true);

alter table app.sync_mutations enable row level security;
alter table app.sync_mutations force row level security;
create policy own_rows on app.sync_mutations for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The purge job finds users with expired log rows in a transaction that acts for no user (withWorkerScanTx), and
-- then deletes per user. It can delete expired rows only.
create policy worker_purge_scan on app.sync_mutations for select to enduva_worker
  using ((select app.current_user_id()) is null and applied_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.sync_mutations as restrictive for delete to enduva_worker
  using (applied_at < (select app.sync_retention_cutoff()));

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Sequence numbers come from app.sync_begin() only; the runtime roles read the feed state, and the purge raises the
-- purge mark. The API logs pushed mutations and never changes a log row; the worker purges expired ones.

grant select on app.sync_state to enduva_api;
grant select, update (purged_seq) on app.sync_state to enduva_worker;

grant select on app.sync_entities to enduva_api;

grant select, insert (user_id, mutation_id, entity, entity_id, op, base_version, status, result_version, reason)
  on app.sync_mutations to enduva_api;
grant select, delete on app.sync_mutations to enduva_worker;
