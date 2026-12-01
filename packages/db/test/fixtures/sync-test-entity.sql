-- TEST ONLY: a minimal synced entity for the sync suites (ADR-0004), never part of the migrations or a hosted
-- database. The test setups apply it to the LOCAL stack as the migration role. It follows the synced-table checklist
-- (packages/db/README.md → Synced tables) exactly as an entity task does, in its own schema so the production
-- schema `app` stays free of it. Idempotent: it creates nothing that already exists.
select pg_advisory_xact_lock(hashtext('enduva.sync_test'));

do $fixture$
begin
  if to_regclass('sync_test.notes') is not null then
    return;
  end if;

  create schema if not exists sync_test;
  revoke all on schema sync_test from public;
  grant usage, create on schema sync_test to enduva_owner;
  grant usage on schema sync_test to enduva_api, enduva_worker;

  create table sync_test.notes (
    id uuid primary key,
    user_id uuid not null references app.profiles (user_id) on delete cascade,
    title text not null check (pg_catalog.length(title) between 1 and 200),
    body text,
    version bigint not null default 1,
    change_seq bigint not null,
    deleted_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index notes_feed_idx on sync_test.notes (user_id, change_seq, id);
  create index notes_purge_idx on sync_test.notes (deleted_at) where deleted_at is not null;

  alter table sync_test.notes owner to enduva_owner;
  alter table sync_test.notes enable row level security;
  alter table sync_test.notes force row level security;
  create policy own_rows on sync_test.notes for all to enduva_api, enduva_worker
    using (user_id = (select app.current_user_id()))
    with check (user_id = (select app.current_user_id()));
  create policy worker_purge_scan on sync_test.notes for select to enduva_worker
    using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
  create policy delete_expired_only on sync_test.notes as restrictive for delete to enduva_worker
    using (deleted_at < (select app.sync_retention_cutoff()));

  create trigger sync_stamp before insert or update on sync_test.notes
    for each row execute function app.sync_stamp();

  grant select, insert (id, user_id, title, body), update (title, body, deleted_at) on sync_test.notes to enduva_api;
  grant select, delete on sync_test.notes to enduva_worker;
end
$fixture$;

-- Registered like an entity task's migration does, so the delivery log may name it.
insert into app.sync_entities (name) values ('note') on conflict do nothing;
