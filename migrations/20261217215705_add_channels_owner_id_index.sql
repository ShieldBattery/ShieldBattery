-- Index to serve lookups of the channels one user owns (server/lib/chat/chat-models.ts
-- `getChannelsOwnedBy`, behind the public profile's channel list, and the owned-channel cap checked
-- on channel creation). The table is small, so a plain build holds its lock only briefly.

CREATE INDEX channels_owner_id_index ON channels (owner_id);
