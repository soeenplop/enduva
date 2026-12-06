-- Strength sessions in the training load (task 2.12, ADR-0006): ownership, RLS and grants of app.workout_load_backfill,
-- and a backfill marker for every user. Hand-written.
--
-- Production applies migrations before the new images run, so the pre-2.12 worker keeps draining
-- app.training_load_recompute for a while and knows nothing of workout loads. This marker is read only by the
-- strength-aware job, which computes each user's missing workout loads when it works the marker, so neither that gap
-- nor a workout the old API writes meanwhile loses a load.

alter table app.workout_load_backfill owner to enduva_owner;
alter table app.workout_load_backfill enable row level security;
alter table app.workout_load_backfill force row level security;
create policy own_rows on app.workout_load_backfill for all to enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker finds the users still to backfill, then works each in their own transaction.
create policy worker_backfill_scan on app.workout_load_backfill for select to enduva_worker
  using ((select app.current_user_id()) is null);

grant select, delete on app.workout_load_backfill to enduva_worker;

-- Every user with a profile: whether any workout lacks its load is decided when the job works the marker.
insert into app.workout_load_backfill (user_id) select user_id from app.profiles;
