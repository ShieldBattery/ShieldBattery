-- The moderation actions feed filtered to one player reads that player's matchmaking bans newest
-- first, paging by `created_at`.
CREATE INDEX idx_matchmaking_bans_triggered_by_created_at ON matchmaking_bans (triggered_by, created_at DESC);
