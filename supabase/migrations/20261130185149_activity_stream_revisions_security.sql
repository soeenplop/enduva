-- Stream revisions (task 1.1, ADR-0003 → Revisions): the API writes every upload under a new revision and points the
-- row at it, so it inserts and updates the column. Hand-written.

grant insert (revision), update (revision) on app.activity_streams to enduva_api;
