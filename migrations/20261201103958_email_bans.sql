-- Email addresses that banned accounts had verified, keyed by the SHA-256 hash of the address's
-- normalized form (see server/lib/users/email-normalization.ts). The address itself is not stored.
-- There is one row per address and account, because several banned accounts can have verified the
-- same address and unbanning one of them must not lift the ban another account contributed.
-- `user_id` has no foreign key so a ban outlives the deletion of the account it came from.
CREATE TABLE email_bans (
  email_hash bytea NOT NULL,
  user_id integer NOT NULL,
  time_banned timestamptz NOT NULL,
  banned_until timestamptz NOT NULL,
  PRIMARY KEY (email_hash, user_id)
);

-- Lifting a ban expires the rows of the account being unbanned.
CREATE INDEX email_bans_user_id ON email_bans (user_id);

-- Banning an account looks up every address it has verified.
CREATE INDEX email_verifications_user_id ON email_verifications (user_id);
