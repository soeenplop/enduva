-- AI food recognition (task 3.8d): the client may choose a recognition's id, so a create retried after a lost
-- response returns the recognition it made instead of a second one (and a second model call). The id is still the
-- primary key: another user's id conflicts, and RLS keeps the row hidden from them.
grant insert (id) on app.ai_recognitions to enduva_api;
