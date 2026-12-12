-- no-transaction

-- Serves the per-player, per-game lookup that keeps a game's matchmaking result notifications from
-- being duplicated (recordGameResultNotifications in server/lib/notifications/notification-model.ts).
-- Without it that lookup reads every notification of each player in the game, and a player gets one
-- of these per ranked game.
--
-- Builds CONCURRENTLY (hence `-- no-transaction`) to avoid locking out writes to `notifications`.

CREATE INDEX CONCURRENTLY idx_notifications_matchmaking_result_game
ON notifications (user_id, (data->>'gameId'))
WHERE data->>'type' = 'matchmakingResult';
