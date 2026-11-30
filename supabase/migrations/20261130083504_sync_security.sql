-- Sync protocol (ADR-0004, task 1.0a): the change-feed functions, the stamp trigger for synced tables, and ownership,
-- RLS and grants of app.sync_state and app.sync_mutations. Hand-written.
--
-- Every write transaction of a user takes one sequence number from app.sync_state and stamps every synced row it
-- writes with it. The row lock on sync_state is held until commit, so a user's sequence numbers become visible in
-- order and a pull can never skip a lower number that commits later. Synced entity tables get the trigger and
-- policies listed in packages/db/README.md → Synced tables.

set role enduva_owner;

-- Functions -------------------------------------------------------------------------------------------------------

-- Tombstones and delivery-log rows older than this are purged (90 days, 02-architecture → Offline-first sync). The
-- purge policies below and the worker's purge read it from here.
create function app.sync_retention_cutoff() returns timestamptz
  language sql
  stable
  set search_path = ''
  as $$ select pg_catalog.now() - interval '90 days' $$;

-- The transaction's sequence number for `p_user_id`: the first call takes `last_seq + 1` and locks the user's
-- sync_state row until commit; later calls in the same transaction return the same number. Writers call it before
-- they lock any entity row, so two writers of one user always lock in the same order (ADR-0004). The cache is a
-- transaction-local setting keyed by transaction id, so a rolled-back savepoint drops it with the sync_state update.
create function app.sync_begin(p_user_id uuid) returns bigint
  language plpgsql
  set search_path = ''
  as $$
declare
  key text;
  cached text := pg_catalog.current_setting('enduva.sync_seq', true);
  seq bigint;
begin
  if p_user_id is null then
    raise exception 'app.sync_begin needs a user' using errcode = '22004';
  end if;
  key := pg_catalog.pg_current_xact_id()::text || ':' || p_user_id::text || ':';
  if cached is not null and pg_catalog.starts_with(cached, key) then
    return pg_catalog.substr(cached, pg_catalog.length(key) + 1)::bigint;
  end if;
  insert into app.sync_state as s (user_id, last_seq) values (p_user_id, 1)
    on conflict (user_id) do update set last_seq = s.last_seq + 1
    returning s.last_seq into seq;
  perform pg_catalog.set_config('enduva.sync_seq', key || seq::text, true);
  return seq;
end
$$;

-- `before insert or update` on every synced table: the database alone sets version, change_seq and the timestamps,
-- so no writer can hide a change from the feed or pick a version.
create function app.sync_stamp() returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  new.change_seq := app.sync_begin(new.user_id);
  new.updated_at := pg_catalog.now();
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := pg_catalog.now();
  else
    new.version := old.version + 1;
    new.created_at := old.created_at;
  end if;
  return new;
end
$$;

-- Sequence numbers only grow, for every role: a stale or hostile update can't rewind the feed or the purge mark.
create function app.sync_state_guard() returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  if new.last_seq < old.last_seq or new.purged_seq < old.purged_seq then
    raise exception 'sync sequence numbers only grow' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function app.sync_retention_cutoff(), app.sync_begin(uuid), app.sync_stamp(), app.sync_state_guard()
  from public;
grant execute on function app.sync_retention_cutoff(), app.sync_begin(uuid) to enduva_api, enduva_worker;

reset role;

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.sync_state owner to enduva_owner;
alter table app.sync_state enable row level security;
alter table app.sync_state force row level security;
create policy own_rows on app.sync_state for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger sync_state_guard before update on app.sync_state
  for each row execute function app.sync_state_guard();

alter table app.sync_mutations owner to enduva_owner;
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
-- Both roles take sequence numbers (through app.sync_begin, which needs insert and update of last_seq); only the
-- purge raises purged_seq. The API logs pushed mutations and never changes a log row; the worker purges expired ones.

grant select, insert (user_id, last_seq), update (last_seq) on app.sync_state to enduva_api, enduva_worker;
grant update (purged_seq) on app.sync_state to enduva_worker;

grant select, insert (user_id, mutation_id, entity, entity_id, op, base_version, status, result_version, reason)
  on app.sync_mutations to enduva_api;
grant select, delete on app.sync_mutations to enduva_worker;
