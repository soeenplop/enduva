-- Account deletion (task 0.13b): the API may read its own user's row of the deletion log. Hand-written.
--
-- The purge cascades away the user's devices, and with them the `device_revoked` answer that tells a client to wipe
-- its local data. A device that was offline during the deletion would then get a generic 401 and keep the data. The
-- log row stays, so the session check answers `device_revoked` for every token of a deleted account instead. RLS
-- (`own_rows`) limits the read to the token's own user.

grant select on app.account_deletions to enduva_api;
