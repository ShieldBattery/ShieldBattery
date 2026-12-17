-- Funding goals shown on the Support page with how much has been raised toward them.
--
-- A 'dated' goal counts the one-time payments tagged with it. A 'monthly' goal is a standing goal
-- for monthly support, counting the subscriptions that currently pay; payments are never tagged
-- with it, and its target is an amount per month.
--
-- A goal runs from `starts_at` until `ends_at`, or with no end when `ends_at` is NULL. Ending a
-- goal sets `ends_at`.
CREATE TABLE funding_goals (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  kind text NOT NULL CHECK (kind IN ('dated', 'monthly')),
  title text NOT NULL,
  description text NOT NULL,
  -- NULL when the goal shows only the amount raised
  target_cents int4 CHECK (target_cents > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  -- NULL once the creating user's account has been deleted
  created_by int4 REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK (kind <> 'monthly' OR target_cents IS NOT NULL),
  -- At most one goal of each kind runs at any time, counting goals that haven't started yet
  CONSTRAINT funding_goals_dated_no_overlap
    EXCLUDE USING gist (tstzrange(starts_at, ends_at) WITH &&) WHERE (kind = 'dated'),
  CONSTRAINT funding_goals_monthly_no_overlap
    EXCLUDE USING gist (tstzrange(starts_at, ends_at) WITH &&) WHERE (kind = 'monthly')
);

CREATE INDEX funding_goals_created_at_index ON funding_goals (created_at DESC);

-- The dated funding goal a one-time payment was made toward. Only set when the goal was running at
-- the time the payment was made.
ALTER TABLE support_payments
  ADD COLUMN funding_goal_id uuid REFERENCES funding_goals (id);

CREATE INDEX support_payments_funding_goal_id_index
  ON support_payments (funding_goal_id)
  WHERE funding_goal_id IS NOT NULL;
