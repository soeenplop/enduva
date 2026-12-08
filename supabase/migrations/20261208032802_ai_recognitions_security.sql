-- AI food recognition (task 3.8a): ownership, RLS and grants of app.ai_recognitions, the worker's queue scan and the
-- private `meal-photos` bucket. Hand-written.
--
-- Flow: `POST /v1/ai/nutrition/recognitions` (API) inserts a `pending` row for a description, or an `awaiting_upload`
-- row and a signed upload URL for `meal-photos/<user_id>/<id>` for a photo, which `…/{id}/submit` turns `pending`.
-- The worker makes the call through the egress gate and writes the items and questions (`ready`) or fails the row.
-- `…/{id}/answers` stores the user's answers and sets the row `pending` again; the worker writes the refined items.
--
-- Claims: the worker sets `claimed_at` with an update that only matches an unclaimed pending row, so a call is sent
-- once even with two workers or after an interrupted run; the API clears it when the answers queue a new call. A
-- pending row claimed longer ago than the lease belongs to a run that stopped: the worker fails it, never resends it.

alter table app.ai_recognitions owner to enduva_owner;
alter table app.ai_recognitions enable row level security;
alter table app.ai_recognitions force row level security;
create policy own_rows on app.ai_recognitions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.ai_recognitions for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- The API creates, submits and answers a recognition; the worker writes the results. Rows go with the account
-- (profile cascade).
grant select, insert (user_id, status, photo, input_text),
  update (status, answers, error, requested_at, claimed_at, completed_at)
  on app.ai_recognitions to enduva_api;
grant select,
  update (status, items, questions, refined_items, error, locale, prompt, model_id, claimed_at, completed_at)
  on app.ai_recognitions to enduva_worker;

-- Meal photos, `<user_id>/<recognition_id>`. Private with no Storage policy, like every bucket: clients only write
-- through a short-lived signed upload URL for one path, and the export and account deletion find the objects under
-- `<user_id>/`. Storage refuses objects over 8 MiB and other types than JPEG, PNG and WebP (the worker also sniffs
-- the content). Each photo is deleted right after its recognition call; the worker's hourly sweep removes any photo
-- older than 3 hours (an abandoned upload, a failed removal). Not backed up (06-deployment).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('meal-photos', 'meal-photos', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do nothing;
