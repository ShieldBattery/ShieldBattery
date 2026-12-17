-- Permission gating the support admin tools, such as running funding goals. Payments, refunds and
-- disputes themselves are handled in the Stripe dashboard, not with this permission.
ALTER TABLE permissions ADD COLUMN manage_support boolean NOT NULL DEFAULT false;
