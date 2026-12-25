-- Batch 2: Postgres owns the AI reply generation, pending turn, lease and send
-- intent (Redis / BullMQ only transport jobs). Expand-only: nullable columns or
-- constant defaults, no new CHECK on an existing table (P1-11 rollback safety).
SET lock_timeout = '5s';

-- 1. conversations: monotonic turn counter, pending turn and processing lease.
-- Turns start at 1000 on purpose: a worker of the previous release keeps writing
-- low Redis-based `debounceTurn` values until it is replaced, and those must
-- never collide with a turn numbered here.
ALTER TABLE "conversations"
  ADD COLUMN "ai_generation" INTEGER NOT NULL DEFAULT 1000,
  -- Every turn up to this one is settled (only ever moves forward).
  ADD COLUMN "ai_answered_generation" INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN "ai_pending_generation" INTEGER,
  -- When the sweeper may re-enqueue the pending turn.
  ADD COLUMN "ai_pending_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "ai_pending_sweeps" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ai_lease_token" UUID,
  ADD COLUMN "ai_lease_expires_at" TIMESTAMPTZ(3);

-- Strictly above every turn already stored for the conversation.
UPDATE "conversations" c
SET "ai_generation" = t."max_turn" + 1000,
    "ai_answered_generation" = t."max_turn" + 1000
FROM (
  SELECT "conversation_id", MAX(("media_metadata"->>'debounceTurn')::integer) AS "max_turn"
  FROM "messages"
  WHERE "sender_type" = 'AI'
    AND CASE
          WHEN jsonb_typeof("media_metadata") = 'object'
          THEN "media_metadata"->>'debounceTurn' ~ '^[0-9]{1,9}$'
          ELSE false
        END
  GROUP BY "conversation_id"
) t
WHERE t."conversation_id" = c."id"
  AND t."max_turn" > 0;

CREATE INDEX "conversations_ai_pending_due_at_idx"
  ON "conversations" ("ai_pending_due_at")
  WHERE "ai_pending_generation" IS NOT NULL;

-- 2. messages: the AI turn a customer message belongs to (NULL: human-handled,
-- rate limited, or stored before this release).
ALTER TABLE "messages"
  ADD COLUMN "ai_generation" INTEGER;

-- 3. ai_reply_turns: one row per generated reply, with its send intent.
CREATE TABLE "ai_reply_turns" (
  "conversation_id"       UUID NOT NULL,
  "generation"            INTEGER NOT NULL,
  "tenant_id"             UUID NOT NULL,
  "message_id"            UUID,
  "kind"                  TEXT NOT NULL DEFAULT 'reply',
  "status"                TEXT NOT NULL DEFAULT 'READY',
  "send_attempted_at"     TIMESTAMPTZ(3),
  "manager_alert_sent_at" TIMESTAMPTZ(3),
  "created_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "ai_reply_turns_pkey" PRIMARY KEY ("conversation_id", "generation"),
  CONSTRAINT "chk_ai_reply_turns_kind" CHECK ("kind" IN ('reply', 'booking', 'escalation')),
  CONSTRAINT "chk_ai_reply_turns_status"
    CHECK ("status" IN ('READY', 'SEND_ATTEMPTED', 'SENT', 'AMBIGUOUS', 'FAILED', 'CANCELLED'))
);
ALTER TABLE "ai_reply_turns" ADD CONSTRAINT "ai_reply_turns_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_reply_turns" ADD CONSTRAINT "ai_reply_turns_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_reply_turns" ADD CONSTRAINT "ai_reply_turns_message_id_fkey"
  FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- Foreign key lookups (tenant / message deletes).
CREATE INDEX "ai_reply_turns_tenant_id_idx" ON "ai_reply_turns" ("tenant_id");
CREATE INDEX "ai_reply_turns_message_id_idx" ON "ai_reply_turns" ("message_id");

ALTER TABLE ai_reply_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_reply_turns FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON ai_reply_turns;
CREATE POLICY tenant_isolation_policy ON ai_reply_turns
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_reply_turns TO stratosfera_app;

-- 4. Narrow cross-tenant discovery for the pending-turn sweeper (RLS stays FORCEd
-- on conversations): ids only, oldest due first, bounded. The per-tenant work
-- then runs inside the tenant's own context.
CREATE OR REPLACE FUNCTION list_due_ai_turns(p_limit INTEGER)
RETURNS TABLE (tenant_id uuid, conversation_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT c.tenant_id, c.id
  FROM conversations c
  WHERE c.ai_pending_generation IS NOT NULL
    AND c.ai_pending_due_at <= now()
    AND (c.ai_lease_expires_at IS NULL OR c.ai_lease_expires_at <= now())
  ORDER BY c.ai_pending_due_at ASC
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
$$;

REVOKE ALL ON FUNCTION list_due_ai_turns(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_due_ai_turns(INTEGER) TO stratosfera_app;
