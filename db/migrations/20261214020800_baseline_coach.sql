-- The coach chat (#86, ADR-0011): ownership, RLS and grants of app.coach_messages and app.coach_changes.
--
-- Flow: `POST /v1/ai/coach/messages` (API) stores the user's message and the coach's answer, and a change row for
-- every write a tool made in that turn. `POST /v1/ai/coach/changes/{id}/undo` marks a change undone and moves the
-- recorded version of the rows it restored on in the older changes that end where it began (ADR-0011).
-- `DELETE /v1/ai/coach/messages` deletes the thread; the changes cascade, the writes they made stay. The worker reads
-- both tables for the data export only.

alter table app.coach_messages enable row level security;
alter table app.coach_messages force row level security;
create policy own_rows on app.coach_messages for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select, insert (user_id, sender, text, tools, prompt, model_id, nutrition), delete on app.coach_messages to enduva_api;
grant select on app.coach_messages to enduva_worker;

alter table app.coach_changes enable row level security;
alter table app.coach_changes force row level security;
create policy own_rows on app.coach_changes for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select, insert (user_id, message_id, tool, card, rows), update (undone_at, rows), delete
  on app.coach_changes to enduva_api;
grant select on app.coach_changes to enduva_worker;
