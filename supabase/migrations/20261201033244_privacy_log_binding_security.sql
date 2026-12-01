-- Privacy event log binding (task G1.3, ADR-0007): ownership, RLS and grants. Hand-written.
--
-- One row: the identity of the privacy event log (its own Postgres, outside this database) that this database's
-- consent and deletion history was written to. The worker (or the privacy-log replay, as the worker) records it the
-- first time it sees the log; from then on the API, the worker and the replay compare it with the log they are
-- given and refuse a different one: after a lost volume the log is recreated empty under a new identity, and must not
-- pass as a log without events. Nobody but an operator (the migration role) changes or removes the row; recovery is in
-- ADR-0007 → Consequences.

alter table app.privacy_log_binding owner to enduva_owner;
alter table app.privacy_log_binding enable row level security;
alter table app.privacy_log_binding force row level security;

-- Not per user: one row for the whole database.
create policy read_binding on app.privacy_log_binding for select to enduva_api, enduva_worker using (true);
create policy bind_once on app.privacy_log_binding for insert to enduva_worker with check (true);

grant select on app.privacy_log_binding to enduva_api;
grant select, insert (log_instance) on app.privacy_log_binding to enduva_worker;
