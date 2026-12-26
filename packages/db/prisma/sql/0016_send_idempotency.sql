-- Batch 7 (P2-3): one send per reminder and per agent reply. Expand-only: a new
-- table and a nullable column the previous release never writes, so the CHECK
-- cannot reject it.
SET lock_timeout = '5s';

-- 1. One row per reminder that was (or may have been) sent. `start_at` is part of
-- the key: a rescheduled booking gets its own reminders. A provably rejected send
-- deletes its row, so a row always means "do not send again".
CREATE TABLE "booking_reminder_sends" (
  "booking_id" UUID NOT NULL,
  "kind"       TEXT NOT NULL,
  "start_at"   TIMESTAMPTZ(3) NOT NULL,
  "tenant_id"  UUID NOT NULL,
  "status"     TEXT NOT NULL DEFAULT 'SENDING',
  "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "booking_reminder_sends_pkey" PRIMARY KEY ("booking_id", "kind", "start_at"),
  CONSTRAINT "chk_booking_reminder_sends_kind" CHECK ("kind" IN ('24h', '2h')),
  CONSTRAINT "chk_booking_reminder_sends_status"
    CHECK ("status" IN ('SENDING', 'SENT', 'AMBIGUOUS'))
);
ALTER TABLE "booking_reminder_sends" ADD CONSTRAINT "booking_reminder_sends_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_reminder_sends" ADD CONSTRAINT "booking_reminder_sends_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Foreign key lookups (tenant deletes).
CREATE INDEX "booking_reminder_sends_tenant_id_idx" ON "booking_reminder_sends" ("tenant_id");

ALTER TABLE booking_reminder_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_reminder_sends FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON booking_reminder_sends;
CREATE POLICY tenant_isolation_policy ON booking_reminder_sends
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON booking_reminder_sends TO stratosfera_app;

-- 2. messages: client key of an agent reply (NULL: every other message). Last, so
-- the lock on `messages` is held as briefly as possible. The tenant policy on
-- `messages` covers the new column. NOT VALID saves one table scan under
-- the exclusive lock: new rows are checked, and every existing row has no key.
ALTER TABLE "messages"
  ADD COLUMN "send_key" TEXT,
  ADD CONSTRAINT "chk_messages_send_key"
    CHECK ("send_key" IS NULL OR char_length("send_key") BETWEEN 1 AND 128) NOT VALID;

-- Plain CREATE INDEX for the same reasons as in 0013. The index starts empty, but
-- building it still reads the table once while the lock above is held.
CREATE UNIQUE INDEX "messages_tenant_id_conversation_id_send_key_key"
  ON "messages" ("tenant_id", "conversation_id", "send_key")
  WHERE "send_key" IS NOT NULL;
