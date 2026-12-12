-- Health-data purge after a withdrawn consent (issue #212, task G1.3, ADR-0007): ownership, RLS and grants of
-- app.health_data_purges, and the two functions the worker purges through. Hand-written.
--
-- Rule (02-architecture → health-data consent): once the `health_data` consent has been withdrawn for 30 days without
-- a new grant, the user's health data is deleted. Account, profile (except the height), settings, consents, devices,
-- custom foods, routines and exercises stay. The worker writes a `health_data_purge` event to the privacy event log
-- first, then calls app.purge_health_data(), then removes the user's Storage objects from before the cutoff. The
-- privacy-log replay calls the same function with the logged cutoff after a restore.
--
-- The worker gets no DELETE grant on live health data (its delete policies on synced tables stay limited to expired
-- tombstones): it purges only through app.purge_health_data(), which deletes only the transaction user's rows and only
-- while the consent was withdrawn for at least 30 days at the cutoff. Both functions are owned by the migration role
-- (postgres, SECURITY DEFINER), like app.queue_due_hevy_syncs(): postgres bypasses RLS, so each one filters by user
-- itself. With `search_path = pg_catalog, pg_temp` every operator and function resolves to pg_catalog (pg_temp is never
-- searched for them), and every table is schema-qualified.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.health_data_purges owner to enduva_owner;
alter table app.health_data_purges enable row level security;
alter table app.health_data_purges force row level security;

create policy own_rows on app.health_data_purges for all to enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker finds the purges whose Storage objects it still has to remove, acting for no user (withWorkerScanTx).
create policy worker_pending_scan on app.health_data_purges for select to enduva_worker
  using ((select app.current_user_id()) is null and objects_removed_at is null);

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Rows are inserted and moved forward by app.purge_health_data() only; the worker reads them and marks the objects
-- removed. The API has no access.

grant select, update (objects_removed_at) on app.health_data_purges to enduva_worker;

-- Functions ---------------------------------------------------------------------------------------------------------

-- The users whose health data is due for purging, at most `p_limit`, oldest withdrawal first: a profile and no
-- deletion request, no active `health_data` grant, the latest withdrawal at least 30 days ago, and no purge since
-- that withdrawal. Only user IDs leave the function.
create function app.due_health_data_purges(p_limit pg_catalog.int4)
  returns setof pg_catalog.uuid
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select w.user_id
    from (
      select c.user_id, max(c.revoked_at) as withdrawn_at
      from app.consents c
      where c.purpose = 'health_data'
      group by c.user_id
      having bool_and(c.revoked_at is not null)
    ) w
    join app.profiles p on p.user_id = w.user_id
    left join app.health_data_purges h on h.user_id = w.user_id
    where w.withdrawn_at <= now() - interval '30 days'
      and (h.purged_before is null or h.purged_before < w.withdrawn_at)
      and not exists (select from app.account_deletions d where d.user_id = w.user_id)
    order by w.withdrawn_at, w.user_id
    limit p_limit
  $$;

-- Deletes the transaction user's health data created before `p_before`, if their `health_data` consent was withdrawn
-- for at least 30 days at `p_before`: no grant was active at that moment, and the latest withdrawal up to then is at
-- least 30 days older. (Every withdrawal up to `p_before` is then at most that latest one, so the consent was withdrawn
-- throughout.) Returns false and changes nothing otherwise, or for a user without a profile.
--
-- Every timestamp it compares is set by the database (created_at by default or by app.sync_stamp()), never by a
-- client, so after a restore the same cutoff deletes exactly the rows that existed when the purge first ran, and none
-- that a later grant brought in.
--
-- * Source rows: activities (their streams, loads, shares, analyses and VO2max estimates cascade), file imports,
--   VO2max readings, body metrics, diary and water entries, workouts (exercises, sets, loads and analyses cascade),
--   daily active energy, medication periods, nutrition goal, training thresholds, food recognitions, overall
--   analyses, and which Enduva workout each Hevy workout became (so a later Hevy sync imports them again).
-- * The height on the profile, unless a grant after the cutoff exists (the user may have entered it again since).
-- * The daily training-load series is derived from all remaining activities and workouts: it is deleted and, if any
--   remain, recomputed from its first day by the worker (app.training_load_recompute).
-- * Synced rows are deleted without tombstones. The user's change feed takes a new sequence number and the purge
--   mark moves to it, so every pull cursor issued before expires and each client resyncs from scratch, dropping its
--   local copies (ADR-0004 → Tombstones).
-- * The purge is recorded in app.health_data_purges, with its Storage objects still to remove.
create function app.purge_health_data(p_before pg_catalog.timestamptz)
  returns pg_catalog.bool
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  uid pg_catalog.uuid := app.current_user_id();
  load_from pg_catalog.date;
begin
  if uid is null then
    raise exception 'app.purge_health_data needs a user' using errcode = '42501';
  end if;
  if p_before is null or p_before > now() then
    return false;
  end if;
  -- Serialises with the user's account purge and with sync writers (both lock the profile or the feed state).
  perform from app.profiles where user_id = uid for update;
  if not found then
    return false;
  end if;
  if exists (
       select from app.consents
       where user_id = uid and purpose = 'health_data' and granted_at < p_before
         and (revoked_at is null or revoked_at > p_before))
     or coalesce((
       select max(revoked_at) from app.consents
       where user_id = uid and purpose = 'health_data' and revoked_at <= p_before
     ) > p_before - interval '30 days', true) then
    return false;
  end if;

  delete from app.activities where user_id = uid and created_at < p_before;
  delete from app.activity_imports where user_id = uid and created_at < p_before;
  delete from app.vo2max_readings where user_id = uid and created_at < p_before;
  delete from app.body_metrics where user_id = uid and created_at < p_before;
  delete from app.diary_entries where user_id = uid and created_at < p_before;
  delete from app.water_entries where user_id = uid and created_at < p_before;
  delete from app.workouts where user_id = uid and created_at < p_before;
  delete from app.daily_active_energy where user_id = uid and created_at < p_before;
  delete from app.medication_periods where user_id = uid and created_at < p_before;
  delete from app.nutrition_goals where user_id = uid and created_at < p_before;
  delete from app.user_thresholds where user_id = uid and created_at < p_before;
  delete from app.ai_recognitions where user_id = uid and created_at < p_before;
  delete from app.overall_analyses where user_id = uid and requested_at < p_before;
  delete from app.hevy_workouts where user_id = uid and created_at < p_before;

  if not exists (
    select from app.consents where user_id = uid and purpose = 'health_data' and granted_at > p_before
  ) then
    update app.profiles set height_cm = null where user_id = uid and height_cm is not null;
  end if;

  select min(date) into load_from from app.daily_training_load where user_id = uid;
  delete from app.daily_training_load where user_id = uid;
  if load_from is not null
     and (exists (select from app.activities where user_id = uid)
          or exists (select from app.workouts where user_id = uid)) then
    insert into app.training_load_recompute as r (user_id, from_date) values (uid, load_from)
      on conflict (user_id) do update set from_date = least(r.from_date, excluded.from_date);
  end if;

  update app.sync_state
    set last_seq = last_seq + 1, purged_seq = last_seq + 1, seq_xact = null
    where user_id = uid;

  insert into app.health_data_purges as h (user_id, purged_before, objects_removed_at) values (uid, p_before, null)
    on conflict (user_id) do update
      set purged_before = greatest(h.purged_before, excluded.purged_before), objects_removed_at = null;
  return true;
end
$$;

revoke all on function app.due_health_data_purges(pg_catalog.int4) from public;
revoke all on function app.purge_health_data(pg_catalog.timestamptz) from public;
grant execute on function app.due_health_data_purges(pg_catalog.int4) to enduva_worker;
grant execute on function app.purge_health_data(pg_catalog.timestamptz) to enduva_worker;
