-- Sprint 3B: Paddle Billing v2, monthly AI & VIP voice metering.
-- Reuses (NOT duplicated here):
--   * tenants.status (TRIAL | ACTIVE | SUSPENDED) stays the workspace lifecycle flag;
--     billing state lives in the new 1:1 `subscriptions` table.
--   * Plan catalogue (limits, prices) stays in packages/shared/src/plans.ts.

-- 1. Enums
CREATE TYPE "PlanTier" AS ENUM ('STARTER', 'PRO', 'BUSINESS_VIP');
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED');

-- 2. subscriptions (tenant-scoped, ENABLE + FORCE RLS)
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan" "PlanTier" NOT NULL DEFAULT 'PRO',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIALING',
    "trial_ends_at" TIMESTAMPTZ(3),
    "paddle_customer_id" TEXT,
    "paddle_subscription_id" TEXT,
    "paddle_price_id" TEXT,
    "current_period_start" TIMESTAMPTZ(3),
    "current_period_end" TIMESTAMPTZ(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "quota_alert_80_period" TEXT,
    "quota_alert_100_period" TEXT,
    "last_paddle_event_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_subscriptions_alert_periods" CHECK (
      ("quota_alert_80_period" IS NULL OR "quota_alert_80_period" ~ '^\d{4}-\d{2}$')
      AND ("quota_alert_100_period" IS NULL OR "quota_alert_100_period" ~ '^\d{4}-\d{2}$')
    )
);

CREATE UNIQUE INDEX "subscriptions_tenant_id_key" ON "subscriptions"("tenant_id");
-- NULLs are distinct: many trialing tenants without a Paddle subscription.
CREATE UNIQUE INDEX "subscriptions_paddle_subscription_id_key" ON "subscriptions"("paddle_subscription_id");
CREATE INDEX "subscriptions_paddle_customer_id_idx" ON "subscriptions"("paddle_customer_id");

ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON subscriptions;
CREATE POLICY tenant_isolation_policy ON subscriptions
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Backfill: every existing workspace starts a fresh 7-day PRO trial (TRIAL_DAYS in
-- packages/shared/src/plans.ts), so nobody is cut off by this deploy.
INSERT INTO "subscriptions" ("id", "tenant_id", "plan", "status", "trial_ends_at", "updated_at")
SELECT gen_random_uuid(), t."id", 'PRO', 'TRIALING', now() + interval '7 days', now()
FROM "tenants" t
ON CONFLICT ("tenant_id") DO NOTHING;

-- 3. billing_webhook_events: global pre-auth idempotency ledger (no tenant RLS; the
--    tenant may be unknown when the event arrives). Append-only for the app role.
CREATE TABLE "billing_webhook_events" (
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "tenant_id" UUID,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("event_id")
);
REVOKE UPDATE, DELETE ON "billing_webhook_events" FROM stratosfera_app;

-- 4. Pre-auth Paddle webhook routing without weakening FORCE RLS on subscriptions.
--    Prefers the subscription id; falls back to the customer id only when it maps
--    to exactly one tenant. Returns the tenant id only.
CREATE OR REPLACE FUNCTION resolve_subscription_tenant_by_paddle(
  p_paddle_subscription_id TEXT,
  p_paddle_customer_id TEXT
) RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT r.tenant_id
  FROM (
    SELECT s.tenant_id, 0 AS prio
    FROM subscriptions s
    WHERE p_paddle_subscription_id IS NOT NULL
      AND s.paddle_subscription_id = p_paddle_subscription_id
    UNION ALL
    SELECT s.tenant_id, 1 AS prio
    FROM subscriptions s
    WHERE p_paddle_customer_id IS NOT NULL
      AND s.paddle_customer_id = p_paddle_customer_id
      AND (SELECT count(*) FROM subscriptions s2
           WHERE s2.paddle_customer_id = p_paddle_customer_id) = 1
  ) r
  ORDER BY r.prio
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_subscription_tenant_by_paddle(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_subscription_tenant_by_paddle(TEXT, TEXT) TO stratosfera_app;
