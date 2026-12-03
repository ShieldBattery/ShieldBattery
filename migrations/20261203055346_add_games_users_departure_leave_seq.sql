-- Adds the netcode-v2 relay's leave sequence number to a recorded mid-game departure. The relay
-- numbers the leaves it decides in a session in the order it decides them, so two departures from
-- the same game can be ordered by it regardless of when their webhooks happened to arrive.
--
-- BIGINT because the relay's value is an unsigned 32-bit integer.
--
-- NOTE: Nullable-column ALTER TABLE is metadata-only, so this is instant and holds no long lock.
-- Populated by recordUserDeparture (server/lib/models/games-users.ts), alongside departure_kind and
-- departure_time. Departures recorded before this column existed have none.

ALTER TABLE games_users ADD COLUMN departure_leave_seq BIGINT NULL;
