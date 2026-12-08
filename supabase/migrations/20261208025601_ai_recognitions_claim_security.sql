-- AI food recognition (task 3.8a): the worker claims a pending call before it sends it, so a call is sent once even
-- with two workers or after an interrupted run. Hand-written.
--
-- The worker sets `claimed_at` in its claim (an update that only matches an unclaimed pending row); the API clears it
-- when the answers queue a new call. A pending row claimed long ago belongs to a run that stopped: the worker fails it
-- instead of sending it again. Unclaimed pending rows are the queue.

grant update (claimed_at) on app.ai_recognitions to enduva_api, enduva_worker;

