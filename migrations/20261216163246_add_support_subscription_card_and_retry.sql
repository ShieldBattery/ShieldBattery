-- The card a subscription is paid with, as last read from Stripe. NULL when it's paid with something
-- other than a card (e.g. Link) or Stripe has no payment method on file for it.
ALTER TABLE support_subscriptions
  ADD COLUMN card_brand text,
  ADD COLUMN card_last4 text,
  ADD COLUMN card_exp_month int2,
  ADD COLUMN card_exp_year int2,
  -- When Stripe next retries the subscription's latest payment, while that payment has failed and
  -- Stripe still has retries left
  ADD COLUMN retry_at timestamptz;
