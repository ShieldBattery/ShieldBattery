-- Each player's numbers from the game (units, resources, worker trade, APM), as a versioned blob
-- written once when the game's results reconcile. Display only.
ALTER TABLE games_users ADD COLUMN stats jsonb;
