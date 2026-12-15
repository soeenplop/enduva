-- Health-data purge after a withdrawn consent (issue #212, task G1.3, ADR-0007): ownership, RLS and grants of
-- app.health_data_purges, the height's write time, and the functions the worker purges through.
--
-- Rule (02-architecture → health-data consent): once the `health_data` consent has been withdrawn for 30 days without
-- a new grant, the user's health data is deleted. Account, profile (except the height), settings, consents, devices,
-- custom foods, routines and exercises stay. The worker writes a `health_data_purge` event with the cutoff to the
-- privacy event log first, then calls app.purge_health_data(), then removes the user's Storage objects from before
-- the cutoff. After a restore, the privacy-log replay applies each logged purge through
-- app.replay_health_data_purge(): the logged event is the proof that the purge was due, so it doesn't depend on the
-- restored consent rows, which may be older than the withdrawal.
--
-- The worker gets no DELETE grant on live health data (its delete policies on synced tables stay limited to expired
-- tombstones): it purges only through these functions, which delete only the transaction user's rows. The functions
-- are owned by enduva_definer (SECURITY DEFINER), like app.queue_due_hevy_syncs(): it bypasses RLS, so each one filters
-- by user itself. With `search_path = pg_catalog, pg_temp` every operator and function resolves to
-- pg_catalog (pg_temp is never searched for them), and every table is schema-qualified.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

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
-- Rows are inserted and moved forward by the purge functions only; the worker reads them and marks the objects
-- removed. The API has no access.

grant select, update (objects_removed_at) on app.health_data_purges to enduva_worker;

-- The height's write time -------------------------------------------------------------------------------------------
--
-- `height_updated_at` is when the height was last written, stamped by the database alone (no runtime role has a grant
-- on it). The purge clears a height written before its cutoff and keeps one entered after it, also in a restored
-- profile.

create function app.stamp_height_time() returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  if tg_op = 'INSERT' then
    new.height_updated_at := case when new.height_cm is null then null else clock_timestamp() end;
  elsif new.height_cm is distinct from old.height_cm then
    new.height_updated_at := clock_timestamp();
  else
    new.height_updated_at := old.height_updated_at;
  end if;
  return new;
end
$$;

revoke all on function app.stamp_height_time() from public;

create trigger stamp_height_time before insert or update on app.profiles
  for each row execute function app.stamp_height_time();

-- Functions ---------------------------------------------------------------------------------------------------------

grant select, delete on app.activities, app.workouts, app.workout_exercises, app.workout_sets, app.vo2max_readings,
  app.body_metrics, app.diary_entries, app.water_entries, app.dishes, app.activity_imports, app.daily_active_energy,
  app.medication_periods, app.nutrition_goals, app.user_thresholds, app.ai_recognitions, app.overall_analyses,
  app.hevy_workouts, app.coach_messages, app.daily_training_load
  to enduva_definer;
grant select, insert (user_id, from_date), update (from_date) on app.training_load_recompute to enduva_definer;
grant select, update (last_seq, purged_seq, seq_xact) on app.sync_state to enduva_definer;
grant select, insert (user_id, purged_before, objects_removed_at), update (purged_before, objects_removed_at)
  on app.health_data_purges to enduva_definer;

set role enduva_definer;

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

-- The deletion both purge functions share, for user `p_user` and cutoff `p_before`. Not callable by any runtime role
-- (no EXECUTE grant); it runs with the privileges of the purge function that calls it. Returns whether any row
-- changed. Every timestamp it compares is set by the database (created_at by default or by app.sync_stamp(), the
-- height's time by app.stamp_height_time()), never by a client, so the same cutoff applied to a restore deletes exactly
-- what existed when the purge first ran and none of what a later grant brought in.
--
-- * Lock order: the user's change-feed row first (`for update`, the lock app.sync_begin() takes), like every sync
--   writer and the tombstone purge, then the rows. It allocates no sequence number unless something changes, so
--   running it again changes nothing.
-- * Source rows: activities (their streams, loads, shares, analyses and VO2max estimates cascade), file imports,
--   VO2max readings, body metrics, diary and water entries, dishes (recipes describe food, not the user, and stay),
--   the coach thread (it quotes diary data; its changes cascade), workouts (exercises, sets, loads and analyses cascade),
--   daily active energy, medication periods, nutrition goal, training thresholds, food recognitions, overall
--   analyses, and which Enduva workout each Hevy workout became (so a later Hevy sync imports them again).
-- * The height, if it was written before the cutoff.
-- * If activities or workouts went, the daily training-load series (derived from all of them) is deleted and, if any
--   remain, recomputed from its first day by the worker (app.training_load_recompute).
-- * If synced rows went (deleted without tombstones), the change feed takes a new sequence number and the purge mark
--   moves to it, so every pull cursor issued before expires and each client resyncs from scratch, dropping its local
--   copies (ADR-0004 → Tombstones).
-- * The purge is recorded in app.health_data_purges, or its cutoff moved forward; a new or later cutoff leaves its
--   Storage objects to remove. The same cutoff again leaves the record as it is.
create function app.health_data_purge_rows(p_user pg_catalog.uuid, p_before pg_catalog.timestamptz)
  returns pg_catalog.bool
  language plpgsql
  volatile
  set search_path = pg_catalog, pg_temp
  as $$
declare
  n pg_catalog.int8;
  synced pg_catalog.int8 := 0;
  sources pg_catalog.int8 := 0;
  other pg_catalog.int8 := 0;
  load_from pg_catalog.date;
begin
  perform from app.sync_state where user_id = p_user for update;

  delete from app.activities where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n; sources := sources + n;
  delete from app.workouts where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n; sources := sources + n;
  -- Exercises and sets of a workout created before the cutoff cascade; these are ones added to a later workout
  -- before the cutoff, which can't happen, but the cutoff rule holds for every row.
  delete from app.workout_exercises where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.workout_sets where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.vo2max_readings where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.body_metrics where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.diary_entries where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.water_entries where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.dishes where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;

  delete from app.activity_imports where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.daily_active_energy where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.medication_periods where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.nutrition_goals where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.user_thresholds where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.ai_recognitions where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.overall_analyses where user_id = p_user and requested_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.hevy_workouts where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.coach_messages where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  update app.profiles set height_cm = null
    where user_id = p_user and height_cm is not null
      and (height_updated_at is null or height_updated_at < p_before);
  get diagnostics n = row_count; other := other + n;

  if sources > 0 then
    select min(date) into load_from from app.daily_training_load where user_id = p_user;
    delete from app.daily_training_load where user_id = p_user;
    if load_from is not null
       and (exists (select from app.activities where user_id = p_user)
            or exists (select from app.workouts where user_id = p_user)) then
      insert into app.training_load_recompute as r (user_id, from_date) values (p_user, load_from)
        on conflict (user_id) do update set from_date = least(r.from_date, excluded.from_date);
    end if;
  end if;

  if synced > 0 then
    update app.sync_state
      set last_seq = last_seq + 1, purged_seq = last_seq + 1, seq_xact = null
      where user_id = p_user;
  end if;

  insert into app.health_data_purges as h (user_id, purged_before, objects_removed_at) values (p_user, p_before, null)
    on conflict (user_id) do update
      set purged_before = excluded.purged_before, objects_removed_at = null
      where h.purged_before < excluded.purged_before;

  return synced + other > 0;
end
$$;

-- The worker's purge: deletes the transaction user's health data created before `p_before`, if their `health_data`
-- consent was withdrawn for at least 30 days at `p_before`: no grant was active at that moment, and the latest
-- withdrawal up to then is at least 30 days older (every withdrawal up to `p_before` is then at most that latest one,
-- so the consent was withdrawn throughout). Returns false and changes nothing otherwise, or for a user without a
-- profile; true once the purge is recorded.
create function app.purge_health_data(p_before pg_catalog.timestamptz)
  returns pg_catalog.bool
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  uid pg_catalog.uuid := app.current_user_id();
begin
  if uid is null then
    raise exception 'app.purge_health_data needs a user' using errcode = '42501';
  end if;
  if p_before is null or p_before > now()
     or not exists (select from app.profiles where user_id = uid)
     or exists (
       select from app.consents
       where user_id = uid and purpose = 'health_data' and granted_at < p_before
         and (revoked_at is null or revoked_at > p_before))
     or coalesce((
       select max(revoked_at) from app.consents
       where user_id = uid and purpose = 'health_data' and revoked_at <= p_before
     ) > p_before - interval '30 days', true) then
    return false;
  end if;
  perform app.health_data_purge_rows(uid, p_before);
  return true;
end
$$;

-- The replay's purge: applies a logged purge with its cutoff to a restored database, for the transaction user. The
-- event in the privacy log is the proof that the purge was due (the worker writes it only after the check above, under
-- the consent lock), so the restored consent rows, which can predate the withdrawal, aren't consulted. Returns whether
-- any row changed; running it again changes nothing. The worker could already remove a whole account, so this adds no
-- power it lacks; only the replay calls it.
create function app.replay_health_data_purge(p_before pg_catalog.timestamptz)
  returns pg_catalog.bool
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  uid pg_catalog.uuid := app.current_user_id();
begin
  if uid is null then
    raise exception 'app.replay_health_data_purge needs a user' using errcode = '42501';
  end if;
  if p_before is null or p_before > now() then
    raise exception 'A purge cutoff must not be in the future' using errcode = '22023';
  end if;
  -- Without a profile there are no rows: they all cascade from it.
  if not exists (select from app.profiles where user_id = uid) then
    return false;
  end if;
  return app.health_data_purge_rows(uid, p_before);
end
$$;

revoke all on function app.due_health_data_purges(pg_catalog.int4) from public;
revoke all on function app.health_data_purge_rows(pg_catalog.uuid, pg_catalog.timestamptz) from public;
revoke all on function app.purge_health_data(pg_catalog.timestamptz) from public;
revoke all on function app.replay_health_data_purge(pg_catalog.timestamptz) from public;
grant execute on function app.due_health_data_purges(pg_catalog.int4) to enduva_worker;
grant execute on function app.purge_health_data(pg_catalog.timestamptz) to enduva_worker;
grant execute on function app.replay_health_data_purge(pg_catalog.timestamptz) to enduva_worker;

set role enduva_owner;
