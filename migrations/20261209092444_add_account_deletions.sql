-- Accounts their owners asked to delete. An account with no row here is a normal account. A row
-- without `finalized_at` is a pending deletion, which the owner cancels by logging in. Once
-- `finalized_at` is set the account has been stripped of its identifying data and can't be logged in
-- to; the row is kept as the permanent marker that the account was deleted. The `users` row itself
-- stays so that games, chat and other records that reference the account keep resolving.
CREATE TABLE account_deletions (
  user_id int4 PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- When the deletion is finalized, unless it is canceled first
  scheduled_for TIMESTAMPTZ NOT NULL,
  -- NULL while the deletion is pending
  finalized_at TIMESTAMPTZ,
  -- When the account's name change history and IP records were removed. These are kept for a while
  -- after finalization so staff can still investigate the account. NULL until then.
  records_purged_at TIMESTAMPTZ
);

-- Finds pending deletions that are due to be finalized.
CREATE INDEX account_deletions_pending_scheduled_for_index
  ON account_deletions (scheduled_for)
  WHERE finalized_at IS NULL;

-- Finds deleted accounts whose name change history and IP records haven't been removed yet.
CREATE INDEX account_deletions_unpurged_finalized_at_index
  ON account_deletions (finalized_at)
  WHERE finalized_at IS NOT NULL AND records_purged_at IS NULL;
