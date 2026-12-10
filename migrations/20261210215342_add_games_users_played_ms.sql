-- Fail instead of waiting for a long time behind another transaction's lock on the table: while
-- this waits, every other query on the table waits behind it.
SET LOCAL lock_timeout = '3s';

-- How long the player was credited with being in the game, in milliseconds of game time, as worked
-- out when the game's results were applied to them. NULL for results applied before this was
-- recorded. It's kept because the evidence it was worked out from isn't all stored, and can change
-- afterwards (a relay report can arrive late), so it couldn't be worked out the same way again.
--
-- This is the only table this migration locks. A migration that changes several busy tables holds
-- the locks it already has while it waits for the next one, so each such table gets a migration of
-- its own.
ALTER TABLE games_users ADD COLUMN played_ms integer;
