-- Sprint 2A: Google Calendar OAuth, 3-mode booking engine (HOURLY / TABLE / MULTI_DAY),
-- per-resource zero double-booking, booking settings on ai_configs.

-- 1. Extensions (idempotent; already enabled in 0002)
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 2. Enums
CREATE TYPE "BookingMode" AS ENUM ('HOURLY', 'TABLE', 'MULTI_DAY');
CREATE TYPE "ResourceKind" AS ENUM ('SPECIALIST', 'TABLE', 'ROOM', 'COURT');
-- New values are not referenced in this migration (ADD VALUE inside a TX is fine on PG 12+).
ALTER TYPE "ChannelType" ADD VALUE IF NOT EXISTS 'MANUAL';
ALTER TYPE "ConnectionStatus" ADD VALUE IF NOT EXISTS 'REVOKED';

-- 3. booking_resources (tenant-scoped, FORCE RLS)
CREATE TABLE "booking_resources" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ResourceKind" NOT NULL DEFAULT 'SPECIALIST',
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "google_calendar_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "booking_resources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_booking_resources_capacity" CHECK ("capacity" >= 1 AND "capacity" <= 1000)
);

CREATE INDEX "booking_resources_tenant_id_is_active_idx" ON "booking_resources"("tenant_id", "is_active");

ALTER TABLE "booking_resources" ADD CONSTRAINT "booking_resources_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE booking_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_resources FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON booking_resources;
CREATE POLICY tenant_isolation_policy ON booking_resources
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- 4. ai_configs booking settings
ALTER TABLE "ai_configs"
  ADD COLUMN "booking_mode" "BookingMode" NOT NULL DEFAULT 'HOURLY',
  ADD COLUMN "booking_buffer_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "check_in_time" TEXT NOT NULL DEFAULT '14:00',
  ADD COLUMN "check_out_time" TEXT NOT NULL DEFAULT '12:00',
  ADD COLUMN "business_address" TEXT,
  ADD COLUMN "google_maps_url" TEXT;

ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_booking_buffer" CHECK ("booking_buffer_minutes" >= 0 AND "booking_buffer_minutes" <= 120),
  ADD CONSTRAINT "chk_ai_configs_check_in_time" CHECK ("check_in_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD CONSTRAINT "chk_ai_configs_check_out_time" CHECK ("check_out_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- 5. bookings: new columns
ALTER TABLE "bookings"
  ADD COLUMN "resource_id" UUID,
  ADD COLUMN "booking_mode" "BookingMode" NOT NULL DEFAULT 'HOURLY',
  ADD COLUMN "party_size" INTEGER,
  ADD COLUMN "adults_count" INTEGER,
  ADD COLUMN "children_count" INTEGER,
  ADD COLUMN "calendar_sync_status" TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
  ADD COLUMN "notes" TEXT;

ALTER TABLE "bookings"
  ADD CONSTRAINT "chk_bookings_calendar_sync_status"
    CHECK ("calendar_sync_status" IN ('NOT_CONNECTED', 'SYNCED', 'PENDING_SYNC', 'FAILED')),
  ADD CONSTRAINT "chk_bookings_party_size" CHECK ("party_size" IS NULL OR "party_size" >= 1),
  ADD CONSTRAINT "chk_bookings_guest_counts"
    CHECK (("adults_count" IS NULL OR "adults_count" >= 1) AND ("children_count" IS NULL OR "children_count" >= 0));

-- 6. Backfill: one default resource per tenant that already has bookings
INSERT INTO "booking_resources" ("id", "tenant_id", "name", "kind", "capacity", "updated_at")
SELECT gen_random_uuid(), t.tenant_id, 'Default', 'SPECIALIST', 1, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "tenant_id" FROM "bookings") AS t;

UPDATE "bookings" b
SET "resource_id" = r."id"
FROM "booking_resources" r
WHERE r."tenant_id" = b."tenant_id" AND r."name" = 'Default' AND b."resource_id" IS NULL;

ALTER TABLE "bookings" ALTER COLUMN "resource_id" SET NOT NULL;

ALTER TABLE "bookings" ADD CONSTRAINT "bookings_resource_id_fkey"
  FOREIGN KEY ("resource_id") REFERENCES "booking_resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 7. Replace the text-resource exclusion constraint with a per-resource one on CONFIRMED rows
ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS excl_bookings_no_overlap;
ALTER TABLE "bookings" DROP COLUMN "calendar_resource_id";

ALTER TABLE "bookings"
  ADD CONSTRAINT bookings_no_overlap_confirmed
  EXCLUDE USING gist (
    tenant_id WITH =,
    resource_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (status = 'CONFIRMED');

-- 8. Indexes for upcoming / availability queries
CREATE INDEX "bookings_tenant_id_status_start_at_idx" ON "bookings"("tenant_id", "status", "start_at");
CREATE INDEX "bookings_tenant_id_resource_id_idx" ON "bookings"("tenant_id", "resource_id");
