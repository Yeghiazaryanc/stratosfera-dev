-- Phase 2.5 Wave 2: AI auto-pause on human reply, calendar auth-failure alerts,
-- Weekly Win email. Purely additive: nullable columns or constant defaults
-- (metadata-only on PG16, no table rewrite).
SET lock_timeout = '5s';

-- 1. Module 4: per-workspace pause length after a human reply (30..60 min).
ALTER TABLE "ai_configs"
  ADD COLUMN "human_reply_pause_minutes" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_human_reply_pause_minutes"
    CHECK ("human_reply_pause_minutes" BETWEEN 30 AND 60);

-- Timed pause end. mode='HUMAN' + ai_paused_until=NULL is a permanent handover;
-- mode='HUMAN' + ai_paused_until set is a timed auto-pause.
ALTER TABLE "conversations"
  ADD COLUMN "ai_paused_until" TIMESTAMPTZ(3);
ALTER TABLE "conversations"
  ADD CONSTRAINT "chk_conversations_pause_mode"
    CHECK ("ai_paused_until" IS NULL OR "mode" = 'HUMAN');
CREATE INDEX "conversations_tenant_id_ai_paused_until_idx"
  ON "conversations" ("tenant_id", "ai_paused_until")
  WHERE "ai_paused_until" IS NOT NULL;

-- 2. Module 5: once-per-incident disconnect alert claim + incident timestamp.
ALTER TABLE "channel_connections"
  ADD COLUMN "disconnect_alert_sent_at" TIMESTAMPTZ(3),
  ADD COLUMN "auth_failed_at" TIMESTAMPTZ(3);

-- 3. Weekly Win email: opt-out toggle (enabled by default).
ALTER TABLE "tenants"
  ADD COLUMN "weekly_win_enabled" BOOLEAN NOT NULL DEFAULT true;

-- Idempotency ledger: at most one weekly email per (tenant, ISO week).
CREATE TABLE "weekly_win_emails" (
  "tenant_id"           UUID NOT NULL,
  "iso_week"            TEXT NOT NULL,
  "status"              TEXT NOT NULL,
  "claimed_at"          TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "sent_at"             TIMESTAMPTZ(3),
  "provider_message_id" TEXT,
  "ai_customers"        INTEGER,
  "upcoming_bookings"   INTEGER,
  CONSTRAINT "weekly_win_emails_pkey" PRIMARY KEY ("tenant_id", "iso_week"),
  CONSTRAINT "chk_weekly_win_emails_status" CHECK ("status" IN ('SENDING', 'SENT')),
  CONSTRAINT "chk_weekly_win_emails_iso_week" CHECK ("iso_week" ~ '^[0-9]{4}-W[0-9]{2}$')
);
ALTER TABLE "weekly_win_emails" ADD CONSTRAINT "weekly_win_emails_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE weekly_win_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE weekly_win_emails FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON weekly_win_emails;
CREATE POLICY tenant_isolation_policy ON weekly_win_emails
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_win_emails TO stratosfera_app;

-- Narrow cross-tenant lookup for the hourly Weekly Win tick (RLS stays FORCEd on
-- tenants): ids + scheduling fields only, never names, members or secrets.
CREATE OR REPLACE FUNCTION list_weekly_win_candidates()
RETURNS TABLE (tenant_id uuid, timezone text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT t.id, t.timezone
  FROM tenants t
  WHERE t.status IN ('TRIAL', 'ACTIVE')
    AND t.weekly_win_enabled;
$$;

REVOKE ALL ON FUNCTION list_weekly_win_candidates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_weekly_win_candidates() TO stratosfera_app;
