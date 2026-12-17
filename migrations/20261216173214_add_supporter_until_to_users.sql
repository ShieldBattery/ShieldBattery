-- When the user's Supporter badge runs out: the later of the end of the paid month of their active
-- monthly support and 30 days after their latest one-time payment, counting only payments that
-- weren't fully refunded or disputed. NULL when neither applies. Recomputed from the support tables
-- whenever those change for the user; a time in the past means the badge has run out.
ALTER TABLE users
  ADD COLUMN supporter_until timestamptz;
