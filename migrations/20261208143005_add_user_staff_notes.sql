-- Notes staff leave on a user's admin page for other staff. Never shown to the user they are about.
CREATE TABLE user_staff_notes (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  user_id int4 NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- NULL once the author's account has been deleted
  author_id int4 REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at TIMESTAMPTZ
);

CREATE INDEX idx_user_staff_notes_user_id_created_at
  ON user_staff_notes (user_id, created_at DESC);
