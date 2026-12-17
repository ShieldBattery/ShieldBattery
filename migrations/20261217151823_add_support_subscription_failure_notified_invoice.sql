-- The renewal invoice the user was last told had failed to be paid. Stripe can report several
-- failures for one invoice (its retries, and a payment the user retries themselves), and the user is
-- told only about the first.
ALTER TABLE support_subscriptions
  ADD COLUMN failure_notified_invoice_id text;
