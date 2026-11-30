-- One Glicko-2 rating per race for players in modes with one player per side (1v1 and 1v1 Fastest).
-- Team modes keep their single rating on `matchmaking_ratings`: their races are drafted after the
-- match forms, so scoring on a drafted race would let a player who expects to lose pick their worst
-- race to soften the loss.
--
-- A row only exists for a race the player has played (or was seeded on from their history). A race
-- with no row is seeded from the player's other races when it's first played. Rows carry across
-- seasons the same way `matchmaking_ratings` rows do: copied into the new season unless it resets
-- MMR.
--
-- Rows are only written while the player's `matchmaking_ratings` row for the same mode and season is
-- locked, so that lock serializes every update to a player's race ratings.
CREATE TABLE matchmaking_race_ratings (
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  matchmaking_type matchmaking_type NOT NULL,
  season_id integer NOT NULL REFERENCES matchmaking_seasons (id) ON DELETE CASCADE,
  race race NOT NULL,
  rating real NOT NULL,
  uncertainty real NOT NULL,
  volatility real NOT NULL,
  -- Rated games on this race since the last MMR reset. A race needs placement-many games before it
  -- can become the player's anchor race.
  lifetime_games integer NOT NULL DEFAULT 0,
  -- Drives per-race inactivity: a race left unplayed for a while comes back more uncertain.
  last_played_date timestamptz NOT NULL,
  PRIMARY KEY (user_id, matchmaking_type, season_id, race)
);

-- The race whose rating `matchmaking_ratings.rating`/`uncertainty` mirror, and whose level points
-- follow. NULL for team modes, and in race-rated modes until one of the player's races has finished
-- placements.
ALTER TABLE matchmaking_ratings ADD COLUMN anchor_race race;

-- `race` is NULL when the row moved the single mode rating: always in team modes, and for every game
-- played before race ratings existed. When it's set, `rating`, `rating_change`, `uncertainty`,
-- `volatility` and `probability` describe that race's rating.
ALTER TABLE matchmaking_rating_changes
  ADD COLUMN race race,
  -- The player's displayed rating after this game: their anchor race's rating after coupling and any
  -- change of anchor. NULL when `race` is NULL, where `rating` is the displayed rating.
  ADD COLUMN display_rating real,
  -- How far each of the player's other race ratings moved because their anchor race's rating moved.
  -- Zero unless the game was played on the anchor race.
  ADD COLUMN coupled_rating_change real;
