-- Sprint 3A: Meta channels (WhatsApp Cloud API + Coexistence, Instagram Direct),
-- Redis message debouncing, Live Inbox + human handoff.
-- Already present since 0001 (NOT duplicated here):
--   * conversations.unread_count (only its CHECK is new)
--   * conversations.human_takeover_at (reused as the handoff timestamp; converted to timestamptz)
--   * messages_tenant_id_external_message_id_key UNIQUE (tenant_id, external_message_id)
--     (NULLs are distinct in Postgres, so it already behaves like a partial unique index)
--   * channel_connections_type_external_account_id_key UNIQUE (type, external_account_id)

-- 1. conversations: handoff metadata + 24h-window tracking
ALTER TABLE "conversations"
  ADD COLUMN "handoff_reason" TEXT,
  ADD COLUMN "last_customer_message_at" TIMESTAMPTZ(3);

ALTER TABLE "conversations"
  ALTER COLUMN "human_takeover_at" TYPE TIMESTAMPTZ(3)
  USING "human_takeover_at" AT TIME ZONE 'UTC';

ALTER TABLE "conversations"
  ADD CONSTRAINT "chk_conversations_unread_count_nonneg" CHECK ("unread_count" >= 0);

UPDATE "conversations" c
SET "last_customer_message_at" = m.last_at
FROM (
  SELECT "conversation_id", MAX("created_at") AT TIME ZONE 'UTC' AS last_at
  FROM "messages"
  WHERE "sender_type" = 'CUSTOMER'
  GROUP BY "conversation_id"
) m
WHERE m."conversation_id" = c."id";

-- Fast Inbox filtering (All / Needs Human / AI Active)
CREATE INDEX "conversations_tenant_id_is_sandbox_mode_last_message_at_idx"
  ON "conversations"("tenant_id", "is_sandbox", "mode", "last_message_at" DESC);

-- 2. ai_configs: per-tenant burst debounce window
ALTER TABLE "ai_configs"
  ADD COLUMN "message_debounce_seconds" INTEGER NOT NULL DEFAULT 12;
ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_message_debounce_seconds"
    CHECK ("message_debounce_seconds" >= 0 AND "message_debounce_seconds" <= 30);

-- 3. Pre-auth webhook routing without weakening RLS.
-- Replaces the unused scalar resolve_channel_tenant(text, text) from 0002.
DROP FUNCTION IF EXISTS resolve_channel_tenant(text, text);

CREATE OR REPLACE FUNCTION resolve_channel_connection_tenant(
  p_type "ChannelType",
  p_external_account_id TEXT
) RETURNS TABLE (tenant_id uuid, connection_id uuid, status "ConnectionStatus")
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  -- (type, external_account_id) is UNIQUE, so at most one row; LIMIT 1 is belt-and-braces.
  -- Returns ids + status only: never encrypted_credentials, metadata or display names.
  SELECT cc.tenant_id, cc.id, cc.status
  FROM channel_connections cc
  WHERE cc.type = p_type
    AND cc.external_account_id = p_external_account_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_channel_connection_tenant("ChannelType", TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_channel_connection_tenant("ChannelType", TEXT) TO stratosfera_app;
