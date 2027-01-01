-- Migration 20261015120001 raised low 3v3 uncertainties to 200, but only on each player's latest row
-- for a mode. That row can be one that was created by queueing and never had a game played in it. A
-- new season's rating is carried over from the latest row with games played, so for those players
-- the raise has to be on that row instead.
--
-- A row that was last played before that migration ran and is still below 200 is one it didn't
-- raise. Rows played since then are left alone: their uncertainty has come down by playing games.
UPDATE matchmaking_ratings mr
SET uncertainty = 200
FROM (
  SELECT DISTINCT ON (r.user_id, r.matchmaking_type) r.user_id, r.matchmaking_type, r.season_id
  FROM matchmaking_ratings r
  JOIN matchmaking_seasons s ON s.id = r.season_id
  WHERE r.matchmaking_type IN ('3v3bgh', '3v3hunters', '3v3fastest')
    AND r.num_games_played > 0
  ORDER BY r.user_id, r.matchmaking_type, s.start_date DESC
) latest_played
WHERE
  mr.user_id = latest_played.user_id
  AND mr.matchmaking_type = latest_played.matchmaking_type
  AND mr.season_id = latest_played.season_id
  AND mr.uncertainty < 200
  AND mr.last_played_date < (
    SELECT installed_on AT TIME ZONE 'UTC'
    FROM _sqlx_migrations
    WHERE version = 20261015120001
  );
