-- A ban or restriction can remember the game and game report a moderator started from. The
-- references are informational, so deleting the game or report clears them rather than the
-- punishment.

-- Clear ban game ids that point at no game, so the foreign key can be added.
UPDATE user_bans SET game_id = NULL
WHERE game_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM games g WHERE g.id = user_bans.game_id);

ALTER TABLE user_bans
  ADD CONSTRAINT user_bans_game_id_fkey FOREIGN KEY (game_id) REFERENCES games (id) ON DELETE SET NULL,
  ADD COLUMN game_report_id UUID REFERENCES game_reports (id) ON DELETE SET NULL;

ALTER TABLE user_restrictions
  ADD COLUMN game_id UUID REFERENCES games (id) ON DELETE SET NULL,
  ADD COLUMN game_report_id UUID REFERENCES game_reports (id) ON DELETE SET NULL;
