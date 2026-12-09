-- no-transaction

-- Finds the whisper sessions other users have open with a user, e.g. to remove a deleted account
-- from everyone's whisper list. The primary key `(user_id, target_user_id)` leads with `user_id`, so
-- without this a lookup by `target_user_id` scans the whole table.
--
-- This builds CONCURRENTLY (hence the `-- no-transaction` directive above, since CREATE INDEX
-- CONCURRENTLY can't run inside a transaction) so the build doesn't block starting whisper sessions.

CREATE INDEX CONCURRENTLY whisper_sessions_target_user_id_index
ON whisper_sessions (target_user_id);
