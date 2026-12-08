-- The preset reason a ban was given for (a `BanReasonKind`, validated by the application), and a
-- note for staff that is never shown to the banned player. `reason` remains the text shown to the
-- player. Bans without a `reason_kind` were given a free-text reason (or none at all).
ALTER TABLE user_bans
  ADD COLUMN reason_kind TEXT,
  ADD COLUMN admin_notes TEXT;
