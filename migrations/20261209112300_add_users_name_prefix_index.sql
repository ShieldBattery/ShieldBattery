-- no-transaction

-- Finds users whose name starts with some text, ignoring case, e.g. to complete a name as it's
-- typed. `users.name` is citext, and the btree behind its unique constraint can't serve a LIKE
-- prefix match, so without this every such search scans the whole table. A query has to match on
-- the same expression to use the index: `lower(name::text) LIKE lower(<pattern>)`.
--
-- `text_pattern_ops` compares character by character instead of by the database's collation, which
-- is what lets a LIKE prefix become an index range.
--
-- This builds CONCURRENTLY (hence the `-- no-transaction` directive above, since CREATE INDEX
-- CONCURRENTLY can't run inside a transaction) so the build doesn't block signups or logins.

CREATE INDEX CONCURRENTLY users_lower_name_prefix_index
ON users (lower(name::text) text_pattern_ops);
