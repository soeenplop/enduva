-- Runs as enduva_owner (db/README.md → Writing a migration).
-- The draft constraint restricts drafts to AI plans. UPDATE on one column permits FOR UPDATE SKIP LOCKED:
-- leave an acceptance in progress to finish and revisit skipped drafts on the next sweep.
grant select (created_at), update (status), delete on app.training_plans to enduva_definer;

set role enduva_definer;

create function app.purge_expired_plan_drafts()
  returns pg_catalog.int4
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with expired as (
      select id
      from app.training_plans
      where status operator(pg_catalog.=) 'draft'
        and created_at operator(pg_catalog.<=) (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(days => 7))
      order by created_at, id
      limit 100
      for update skip locked
    ), removed as (
      delete from app.training_plans p using expired e
      where p.id operator(pg_catalog.=) e.id
      returning 1
    )
    select pg_catalog.count(*)::pg_catalog.int4 from removed
  $$;

revoke all on function app.purge_expired_plan_drafts() from public;
grant execute on function app.purge_expired_plan_drafts() to enduva_worker;

set role enduva_owner;
