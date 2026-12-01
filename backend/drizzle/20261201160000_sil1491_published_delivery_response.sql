-- SIL-1491 (UX-05) — the customer's delivery response must attach to a
-- PUBLISHED delivery event ("Đã giao hàng" from staff/external completion)
-- even when no driver report (delivery_attempts row) exists behind it:
-- delivery_attempt_id becomes nullable. Attempt-linked responses are
-- unchanged.
ALTER TABLE "customer_delivery_responses" ALTER COLUMN "delivery_attempt_id" DROP NOT NULL;
