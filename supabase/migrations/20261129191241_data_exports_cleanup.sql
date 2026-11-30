-- Data export (task 0.13c): the worker's scan also finds failed exports whose ZIP may still be in Storage.
-- Hand-written.
--
-- A build can fail after Storage already kept the upload (the ready update failed, or the upload answered too late).
-- The worker then marks the export `failed` with `expires_at = now()`: "remove its object". The scan picks it up like an
-- overdue ready export, deletes `exports/<user_id>/<id>.zip` and clears `expires_at`, so a failed cleanup is retried
-- on the next run and no ZIP with account data is left behind.

alter policy worker_queue on app.data_exports
  using (
    (select app.current_user_id()) is null
    and (status = 'pending' or (status in ('ready', 'failed') and expires_at <= now()))
  );
