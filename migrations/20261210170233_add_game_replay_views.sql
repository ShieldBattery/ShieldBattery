-- One row per request to watch or download a game's replay. Replay files are fetched straight from
-- the CDN, so these rows are the only record that a replay was opened. Rows are raw events: the
-- same user can appear many times, and the number of distinct viewers is computed when read.
-- `user_id` is null for a logged-out viewer.

CREATE TABLE game_replay_views (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  user_id int4 REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('watch', 'download')),
  viewed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX game_replay_views_game_id_user_id_index
  ON game_replay_views (game_id, user_id);
