-- Sprint 2C: client scope addendum — 24/7 mode, deposit link, outbound booking
-- webhook (Zapier / Make), contact email lookups, waitlist.
-- `contacts.email` already exists since 0001; only its partial index is new.

-- 1. ai_configs: 24/7 mode, deposit link, outbound booking webhook
ALTER TABLE "ai_configs"
  ADD COLUMN "is_24_7" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "deposit_payment_url" TEXT,
  ADD COLUMN "booking_webhook_url" TEXT,
  -- AES-256-GCM (TokenCipher `v1:iv:tag:cipher`); never logged or returned in plaintext
  ADD COLUMN "booking_webhook_secret_enc" TEXT;

ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_deposit_payment_url"
    CHECK ("deposit_payment_url" IS NULL OR "deposit_payment_url" ~ '^https?://'),
  ADD CONSTRAINT "chk_ai_configs_booking_webhook_url"
    CHECK ("booking_webhook_url" IS NULL OR "booking_webhook_url" ~ '^https?://');

-- 2. contacts: email lookups (partial index; not expressible in Prisma)
CREATE INDEX "contacts_tenant_id_email_idx"
  ON "contacts"("tenant_id", "email") WHERE "email" IS NOT NULL;

-- 3. waitlist_entries (tenant-scoped, FORCE RLS)
CREATE TYPE "WaitlistStatus" AS ENUM ('OPEN', 'NOTIFIED', 'BOOKED', 'CANCELLED');

CREATE TABLE "waitlist_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "service_id" UUID,
    "preferred_date" TEXT,
    "preferred_time_note" TEXT,
    "notes" TEXT,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_waitlist_entries_preferred_date"
      CHECK ("preferred_date" IS NULL OR "preferred_date" ~ '^\d{4}-\d{2}-\d{2}$')
);

CREATE INDEX "waitlist_entries_tenant_id_status_created_at_idx"
  ON "waitlist_entries"("tenant_id", "status", "created_at" DESC);
CREATE INDEX "waitlist_entries_contact_id_idx" ON "waitlist_entries"("contact_id");

ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_contact_id_fkey"
  FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE waitlist_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON waitlist_entries;
CREATE POLICY tenant_isolation_policy ON waitlist_entries
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
