-- A record of staff actions that leave no other record of who took them, written in the same
-- transaction as the action itself. Actions by channel owners and channel moderators are included.
CREATE TABLE staff_actions (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  -- Text rather than an enum so a new kind needs no migration. Both the Node server and server-rs
  -- write rows, each with the kinds it knows about.
  kind TEXT NOT NULL,
  -- NULL once the acting user's account has been deleted
  actor_id int4 REFERENCES users(id) ON DELETE SET NULL,
  -- The user the action was taken on, if it had one. NULL once their account has been deleted.
  target_user_id int4 REFERENCES users(id) ON DELETE SET NULL,
  -- The channel, game and message the action was about, where they apply. These have no foreign
  -- keys because the row must outlive what it names: deleting a channel or a message is itself a
  -- logged action.
  channel_id int4,
  game_id uuid,
  message_id uuid,
  -- The reason the acting user gave, for actions that collect one
  reason TEXT,
  -- Facts specific to the kind of action, e.g. a channel's name at the time or the previous value
  -- of what was changed
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX staff_actions_target_user_id_created_at_index
  ON staff_actions (target_user_id, created_at DESC);

-- Message deletes keep a copy of the deleted message for a limited time. This finds the rows that
-- still hold one, so copies past their retention can be cleared.
CREATE INDEX staff_actions_deleted_message_copies_index
  ON staff_actions (created_at)
  WHERE kind = 'chatMessageDelete' AND details ? 'message';
