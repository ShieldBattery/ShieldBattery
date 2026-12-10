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
-- that reads or writes existing rows belongs in the server (see `history_version` below).
ALTER TABLE users
  ADD COLUMN title text,
  ADD CONSTRAINT users_title_fkey FOREIGN KEY (id, title) REFERENCES user_titles (user_id, title_id);

-- How long the player was credited with being in the game, in milliseconds of game time, as worked
-- out when the game's results were applied to them. NULL for results applied before this was
-- recorded. It's kept because the evidence it was worked out from isn't all stored, and can change
-- afterwards (a relay report can arrive late), so it couldn't be worked out the same way again.
ALTER TABLE games_users ADD COLUMN played_ms integer;

-- Running per-user measurements that titles are earned from. `metrics` maps a metric's name (see
-- `PROGRESS_METRICS` in common/progress.ts) to its value, and a metric that isn't present is 0, so
-- new metrics can be added without changing this table.
CREATE TABLE user_progress (
  user_id integer PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  metrics jsonb NOT NULL DEFAULT '{}'
);

-- What the server has brought every user's progress and titles up to date with. It compares these
-- with its own values after it starts, and does the work again when they differ.
CREATE TABLE title_progress_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  -- The version up to which every user's progress has been derived from the history the database
  -- keeps (games, ratings, chat messages and so on). Each metric is derived starting from some
  -- version, and the server derives the ones that are newer than this. 0 means nothing has been
  -- derived, which is how progress from before metrics were recorded gets filled in.
  history_version integer NOT NULL DEFAULT 0,
  -- A hash of what every user's progress was last checked against in full (the title catalog and
  -- the history version), or NULL if that has never happened. A title added to the catalog reaches
  -- the users who already qualify for it through this check.
  catalog_check_hash text,
  swept_at timestamptz
);

INSERT INTO title_progress_state DEFAULT VALUES;
