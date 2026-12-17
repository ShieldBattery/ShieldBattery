-- When the email was removed from the Stripe customer, once the account it belongs to was deleted.
-- Stripe sends receipts to the customer's email and shows it in the dashboard, so a deleted account
-- must not leave its owner's address there. The row itself is kept: Stripe events for the customer's
-- later refunds and disputes are matched to the user through it.
ALTER TABLE support_customers
  ADD COLUMN email_removed_at timestamptz;
