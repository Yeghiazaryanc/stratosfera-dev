-- Batch 2 (P2-5): hot-path indexes, apart from 0012 so that building them never
-- extends its lock on `conversations`.
--
-- Plain CREATE INDEX on purpose: CONCURRENTLY cannot run in the implicit
-- transaction of a multi-statement migration, so each index would need its own
-- single-statement file without `lock_timeout`, and a failed build would leave an
-- INVALID index to clean up by hand. At the pre-launch table size this blocks
-- writes only briefly. Use CONCURRENTLY for new indexes once these tables are large.
SET lock_timeout = '5s';

-- Per-turn plan quota count (non-sandbox AI replies this month).
CREATE INDEX "messages_tenant_id_created_at_ai_idx"
  ON "messages" ("tenant_id", "created_at")
  WHERE "sender_type" = 'AI';

-- Customer messages answered by one AI turn.
CREATE INDEX "messages_conversation_id_ai_generation_idx"
  ON "messages" ("conversation_id", "ai_generation")
  WHERE "ai_generation" IS NOT NULL;

-- Upcoming bookings of the chat contact (loaded on every turn).
CREATE INDEX "bookings_tenant_id_contact_id_end_at_idx"
  ON "bookings" ("tenant_id", "contact_id", "end_at");
