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

-- The title catalog that every user's progress was last checked against in full. The server
-- compares this with its own catalog at startup, and rechecks every user when they differ, which is
-- how a title added to the catalog reaches the users who already qualify for it.
CREATE TABLE title_catalog_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  catalog_hash text NOT NULL,
  swept_at timestamptz NOT NULL
);

-- Fills in every metric that can be derived from what users did before metrics were recorded. Each
-- one is counted from the same rows, with the same conditions, that the server counts it from as
-- things happen. `peakDivision` is not derived here, because placing points into a division depends
-- on division tables that live in the server's code: the server derives it before its first check
-- of every user.
WITH stats AS (
  SELECT
    user_id,
    p_wins + p_losses + t_wins + t_losses + z_wins + z_losses + r_wins + r_losses AS games_played,
    p_wins, t_wins, z_wins, r_wins
  FROM user_stats
),
ranked AS (
  SELECT
    user_id,
    SUM(wins) FILTER (WHERE matchmaking_type = '1v1') AS wins_1v1,
    SUM(wins) FILTER (WHERE matchmaking_type = '2v2') AS wins_2v2,
    SUM(wins) FILTER (WHERE matchmaking_type IN ('2v2bgh', '3v3bgh')) AS wins_bgh,
    COUNT(DISTINCT season_id) FILTER (WHERE num_games_played > 0) AS seasons
  FROM matchmaking_ratings
  GROUP BY user_id
),
leagues AS (
  SELECT user_id, SUM(wins) AS wins
  FROM league_users
  GROUP BY user_id
),
played AS (
  -- A player's own time in a game is the relay's frame count when their result report arrived,
  -- where the relay recorded one, and the game's reported length otherwise. Games with computer
  -- players never have their results applied, so they're left out here too.
  SELECT
    gu.user_id,
    SUM(GREATEST(COALESCE(gu.relay_report_frame * 42, g.game_length, 0), 0)) AS ms_played,
    COUNT(*) FILTER (WHERE g.config->>'gameType' = 'ums') AS ums_games,
    COUNT(*) FILTER (WHERE gu.result = 'win' AND g.config->>'gameType' = 'ffa') AS ffa_wins
  FROM games_users gu
  JOIN games g ON g.id = gu.game_id
  WHERE g.results IS NOT NULL
    AND g.disputable IS NOT TRUE
    AND gu.result IN ('win', 'loss', 'draw')
    AND NOT (g.config->'teams' @? '$[*][*] ? (@.isComputer == true)')
  GROUP BY gu.user_id
),
ranked_wins AS (
  SELECT
    c.user_id,
    c.matchmaking_type,
    g.assigned_matchup,
    COALESCE(gu.relay_report_frame * 42, g.game_length, 0) AS ms_played
  FROM matchmaking_rating_changes c
  JOIN games g ON g.id = c.game_id
  JOIN games_users gu ON gu.game_id = c.game_id AND gu.user_id = c.user_id
  WHERE c.outcome = 'win'
),
feats AS (
  SELECT
    user_id,
    COUNT(*) FILTER (WHERE ms_played > 0 AND ms_played < 240000) AS quick_wins,
    COUNT(*) FILTER (WHERE ms_played > 3600000) AS long_wins,
    COUNT(*) FILTER (
      WHERE matchmaking_type IN ('1v1', '1v1fastest') AND assigned_matchup IN ('p-p', 't-t', 'z-z')
    ) AS mirror_wins
  FROM ranked_wins
  GROUP BY user_id
),
chat AS (
  SELECT user_id, COUNT(*) AS messages
  FROM channel_messages
  WHERE data->>'type' = 'message'
  GROUP BY user_id
),
derived AS (
  SELECT
    u.id AS user_id,
    jsonb_strip_nulls(jsonb_build_object(
      'gamesPlayed', NULLIF(s.games_played, 0),
      'raceWinsP', NULLIF(s.p_wins, 0),
      'raceWinsT', NULLIF(s.t_wins, 0),
      'raceWinsZ', NULLIF(s.z_wins, 0),
      'raceWinsR', NULLIF(s.r_wins, 0),
      'rankedWins1v1', NULLIF(r.wins_1v1, 0),
      'rankedWins2v2', NULLIF(r.wins_2v2, 0),
      'rankedWinsBgh', NULLIF(r.wins_bgh, 0),
      'rankedSeasons', NULLIF(r.seasons, 0),
      'leagueWins', NULLIF(l.wins, 0),
      'msPlayed', NULLIF(p.ms_played, 0),
      'umsGames', NULLIF(p.ums_games, 0),
      'ffaWins', NULLIF(p.ffa_wins, 0),
      'rankedQuickWins', NULLIF(f.quick_wins, 0),
      'rankedLongWins', NULLIF(f.long_wins, 0),
      'rankedMirrorWins', NULLIF(f.mirror_wins, 0),
      'chatMessages', NULLIF(c.messages, 0)
    )) AS metrics
  FROM users u
  LEFT JOIN stats s ON s.user_id = u.id
  LEFT JOIN ranked r ON r.user_id = u.id
  LEFT JOIN leagues l ON l.user_id = u.id
  LEFT JOIN played p ON p.user_id = u.id
  LEFT JOIN feats f ON f.user_id = u.id
  LEFT JOIN chat c ON c.user_id = u.id
)
INSERT INTO user_progress (user_id, metrics)
SELECT user_id, metrics
FROM derived
WHERE metrics <> '{}'::jsonb;
