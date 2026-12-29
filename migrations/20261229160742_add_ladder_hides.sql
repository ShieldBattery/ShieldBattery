-- Users that staff have hidden from the ladder of a particular matchmaking type and season, e.g.
-- because they got their points by exploiting. Their ratings and finalized ranks are left as they
-- are, and whatever reads the ladder leaves them out, so deleting a row puts the user back where they
-- were.
CREATE TABLE ladder_hides (
  season_id int4 NOT NULL REFERENCES matchmaking_seasons(id) ON DELETE CASCADE,
  matchmaking_type matchmaking_type NOT NULL,
  user_id int4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- NULL once the account of the staff member who hid the user has been deleted
  hidden_by int4 REFERENCES users(id) ON DELETE SET NULL,
  hidden_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Only shown to staff
  reason TEXT,
  PRIMARY KEY (season_id, matchmaking_type, user_id)
);

CREATE INDEX ladder_hides_user_id_index ON ladder_hides (user_id);
