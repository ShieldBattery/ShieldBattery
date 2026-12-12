-- Fail instead of waiting for a long time behind another transaction's lock on `users`: while this
-- waits, every other query on the table waits behind it.
SET LOCAL lock_timeout = '3s';

-- Titles a user holds (see `TITLES` in common/titles.ts, whose ids are stored in `title_id`). A row
-- is written once, when the title is earned or granted. Revoking a title keeps its row and sets
-- `revoked_at`, so a revoked title isn't simply earned again the next time the user's progress is
-- checked. The default title is held by everyone and has no row.
CREATE TYPE title_source AS ENUM ('earned', 'granted');

CREATE TABLE user_titles (
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title_id text NOT NULL,
  unlocked_at timestamptz NOT NULL DEFAULT now(),
  source title_source NOT NULL,
  -- The admin who granted the title, for `granted` titles.
  granted_by integer REFERENCES users (id) ON DELETE SET NULL,
  revoked_at timestamptz,
  revoked_by integer REFERENCES users (id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, title_id)
);

-- The title the user displays, or NULL for the default one. The foreign key only guarantees the
-- user has a row for the title: whether that row is revoked is checked by the code that equips and
-- revokes titles.
--
-- This takes an exclusive lock on `users` until the migration commits, which blocks every query
-- that reads the table. Keep this migration to schema changes that finish immediately: anything
-- that reads or writes existing rows belongs in the server (see `history_version` below). `users`
-- is also the only existing table this migration may lock, since waiting for a lock on another one
-- would keep `users` blocked for as long as the wait lasts.
ALTER TABLE users
  ADD COLUMN title text,
  ADD CONSTRAINT users_title_fkey FOREIGN KEY (id, title) REFERENCES user_titles (user_id, title_id);

-- Running per-user measurements that titles are earned from. `metrics` maps a metric's name (see
-- `PROGRESS_METRICS` in common/progress.ts) to its value, and a metric that isn't present is 0, so
-- new metrics can be added without changing this table.
CREATE TABLE user_progress (
  user_id integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  metrics jsonb NOT NULL DEFAULT '{}'
);

-- What the server has brought every user's progress and titles up to date with, and how far it has
-- got with work of that kind that is still going on. It compares these with its own values and does
-- what is still owed.
CREATE TABLE title_progress_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  -- The version up to which every user's progress has been derived from the history the database
  -- keeps (games, ratings, chat messages and so on). Each metric is derived starting from some
  -- version, and the server derives the ones that are newer than this. 0 means nothing has been
  -- derived, which is how progress from before metrics were recorded gets filled in.
  --
  -- A server only records the metrics up to its own version, so it lowers this to that version
  -- before it accepts connections: a later server then derives the newer metrics again.
  --
  -- A server build without titles records no progress and leaves this row alone. After one has
  -- run, reset this row by hand before a build with titles starts again, or what happened in
  -- between is never counted (see "Rolling back to an older server build" in docs/DEPLOYMENT.md).
  history_version integer NOT NULL DEFAULT 0,
  -- A derivation from history that hasn't finished: the version it is bringing every user up to,
  -- and the highest user ID it has finished (NULL before the first batch of users). Both are NULL
  -- when none is going on. The user ID is stored in the same transaction as each batch's progress,
  -- so a derivation that is interrupted goes on after the last batch that was stored, and no user
  -- is derived twice. A server drops a derivation toward any version but its own.
  deriving_version integer,
  derived_through_user_id integer,
  -- Whether every user still has to be checked against the title catalog. Set when a derivation
  -- starts, and when a server whose catalog differs from `catalog_hash` starts; cleared when a
  -- check finishes. So the titles that derived progress earns, and the ones that a server with
  -- another catalog didn't unlock, are unlocked however the work in between was interrupted.
  catalog_check_pending boolean NOT NULL DEFAULT false,
  -- The hash of the title catalog that every user's progress was last checked against in full, or
  -- NULL if that has never happened. A title added to the catalog reaches the users who already
  -- qualify for it through this check.
  catalog_hash text,
  catalog_checked_at timestamptz,
  CHECK (deriving_version IS NOT NULL OR derived_through_user_id IS NULL)
);

INSERT INTO title_progress_state DEFAULT VALUES;
