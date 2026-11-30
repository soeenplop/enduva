-- Privacy event log (task G1.3, ADR-0007): the worker records a deletion that is in the privacy event log but missing
-- here, as `DELETE /v1/me` would have (the request stopped between its log write and its commit), and the
-- privacy-log replay does the same after a restore (apps/api src/account-deletion/reconcile.ts). Hand-written.
--
-- Still for the job's user only (the `own_rows` policy), and only `user_id`: `requested_at` keeps its default and
-- `completed_at` is set by the purge. Nothing deletes a row (append-only, 20261129021555_account_deletion_security).

grant insert (user_id) on app.account_deletions to enduva_worker;
