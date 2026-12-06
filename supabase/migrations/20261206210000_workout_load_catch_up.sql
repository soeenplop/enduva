-- Catch-up for the strength training load backfill (#396, task 2.12, ADR-0006). Hand-written.
--
-- During the 2.12 rollout the pre-2.12 API could save, change or delete a workout after the strength-aware worker had
-- already worked that user's backfill marker, without requesting a recompute. This re-inserts the marker for every
-- user with a live workout whose load is missing or stale (the job's own test in `recomputeUserLoad`), or with a stored
-- load on a deleted workout that the series may still count, so the job rewrites the series. Idempotent: a user who
-- already has a marker keeps it. Without an active `health_data` consent the job reads no health data and only leaves a
-- recompute request for after a new grant.

insert into app.workout_load_backfill (user_id)
select distinct w.user_id
from app.workouts w
left join app.workout_load l on l.workout_id = w.id
where (w.deleted_at is null and (l.workout_id is null or l.local_date is null or l.workout_version <> w.version))
   or (w.deleted_at is not null and l.workout_id is not null)
on conflict (user_id) do nothing;
