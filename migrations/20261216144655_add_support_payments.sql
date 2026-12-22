-- The Stripe customer that each user's support payments are made as. Created the first time a user
-- starts a checkout, then reused for every later one.
CREATE TABLE support_customers (
  user_id int4 PRIMARY KEY REFERENCES users (id),
  stripe_customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Monthly support subscriptions, as last read from Stripe. Rows are kept after a subscription
-- ends.
CREATE TABLE support_subscriptions (
  stripe_subscription_id text PRIMARY KEY,
  user_id int4 NOT NULL REFERENCES users (id),
  -- Stripe's subscription status, e.g. 'active', 'past_due', 'canceled'
  stripe_status text NOT NULL,
  amount_cents int4 NOT NULL,
  currency text NOT NULL,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  canceled_at timestamptz,
  ended_at timestamptz,
  -- When the subscription was created in Stripe
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_subscriptions_user_id_created_at_index
  ON support_subscriptions (user_id, created_at DESC);

-- Every support payment: one-time payments and each paid month of a subscription. A refund or
-- dispute updates the payment it applies to.
CREATE TABLE support_payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id int4 NOT NULL REFERENCES users (id),
  kind text NOT NULL CHECK (kind IN ('oneTime', 'monthly')),
  amount_cents int4 NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'refunded', 'partiallyRefunded', 'disputed')),
  refunded_cents int4 NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  stripe_payment_intent_id text NOT NULL UNIQUE,
  -- Set for monthly payments only
  stripe_invoice_id text UNIQUE,
  stripe_subscription_id text,
  -- A Stripe page showing the payment's receipt
  receipt_url text,
  paid_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_payments_user_id_paid_at_index
  ON support_payments (user_id, paid_at DESC);

-- Stripe webhook events that have been processed. Stripe delivers an event at least once, so an
-- event whose id is here is skipped.
CREATE TABLE stripe_processed_events (
  event_id text PRIMARY KEY,
  -- Stripe's event type, e.g. 'invoice.paid'
  kind text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
