-- Batch 6 (P1-2): one payable Paddle checkout per workspace. Expand-only: nullable
-- columns the previous release never writes, so the CHECK cannot reject it. The
-- tenant policy on `subscriptions` (0007) covers new columns.
SET lock_timeout = '5s';

ALTER TABLE "subscriptions"
  ADD COLUMN "pending_checkout_transaction_id" TEXT,
  ADD COLUMN "pending_checkout_price_id" TEXT,
  ADD COLUMN "pending_checkout_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "chk_subscriptions_pending_checkout" CHECK (
    num_nulls(
      "pending_checkout_transaction_id",
      "pending_checkout_price_id",
      "pending_checkout_at"
    ) IN (0, 3)
  );

-- Plain CREATE INDEX for the same reasons as in 0013; the index starts empty.
CREATE UNIQUE INDEX "subscriptions_pending_checkout_transaction_id_key"
  ON "subscriptions" ("pending_checkout_transaction_id")
  WHERE "pending_checkout_transaction_id" IS NOT NULL;
