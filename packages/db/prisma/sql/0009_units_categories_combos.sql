-- Phase 2.5 / Wave 1: service & resource categories, multi-unit resources
-- (`unit_capacity` parallel identical units, `quantity` per booking) and
-- sequential combo bookings (`combo_group_id` / `combo_position`).
--
-- Lock profile (PG16): every ADD COLUMN uses a constant default (metadata-only,
-- no rewrite). The exclusion constraint is rebuilt in place: Postgres cannot
-- build an EXCLUDE constraint CONCURRENTLY or NOT VALID, so `bookings` is held
-- ACCESS EXCLUSIVE while the GiST index is built (fast on the current table
-- size; `lock_timeout` aborts instead of queueing behind long transactions).

SET lock_timeout = '5s';

-- 1. Categories (free text, compared through a normalized key in the app)
ALTER TABLE "services" ADD COLUMN "category" TEXT;
ALTER TABLE "booking_resources" ADD COLUMN "category" TEXT;
ALTER TABLE "services"
  ADD CONSTRAINT "chk_services_category" CHECK ("category" IS NULL OR char_length("category") BETWEEN 1 AND 60);
ALTER TABLE "booking_resources"
  ADD CONSTRAINT "chk_booking_resources_category" CHECK ("category" IS NULL OR char_length("category") BETWEEN 1 AND 60);

-- 2. Parallel units per resource (orthogonal to `capacity` = guests per unit)
ALTER TABLE "booking_resources" ADD COLUMN "unit_capacity" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "booking_resources"
  ADD CONSTRAINT "chk_booking_resources_unit_capacity" CHECK ("unit_capacity" BETWEEN 1 AND 1000);

-- 3. Booking quantity, unit-capacity flag and combo grouping
ALTER TABLE "bookings"
  ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "uses_unit_capacity" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "combo_group_id" UUID,
  ADD COLUMN "combo_position" SMALLINT;
ALTER TABLE "bookings"
  ADD CONSTRAINT "chk_bookings_quantity" CHECK ("quantity" BETWEEN 1 AND 1000),
  ADD CONSTRAINT "chk_bookings_combo_pair" CHECK (("combo_group_id" IS NULL) = ("combo_position" IS NULL)),
  ADD CONSTRAINT "chk_bookings_combo_position" CHECK ("combo_position" IS NULL OR "combo_position" BETWEEN 1 AND 3);

CREATE INDEX "bookings_tenant_id_combo_group_id_idx" ON "bookings"("tenant_id", "combo_group_id");

-- 4. Flag + per-row quantity guard (BEFORE): `uses_unit_capacity` always mirrors
--    the resource mode (unit_capacity > 1) and can never be spoofed by a client.
--    A CONFIRMED row may never ask for more units than the resource has — this
--    also covers single-unit resources, which the GiST constraint alone would not.
CREATE OR REPLACE FUNCTION bookings_sync_unit_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_cap INTEGER;
BEGIN
  SELECT unit_capacity INTO v_cap FROM booking_resources WHERE id = NEW.resource_id;
  v_cap := COALESCE(v_cap, 1);
  NEW.uses_unit_capacity := v_cap > 1;
  IF NEW.status = 'CONFIRMED' AND NEW.quantity > v_cap THEN
    RAISE EXCEPTION 'bookings_unit_capacity: booking quantity exceeds the resource unit capacity'
      USING ERRCODE = '23P01', CONSTRAINT = 'bookings_unit_capacity';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER bookings_sync_unit_capacity
  BEFORE INSERT OR UPDATE OF resource_id, quantity, status, uses_unit_capacity ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION bookings_sync_unit_capacity();

-- 5. Exclusion constraint now only guards single-unit resources
ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS bookings_no_overlap_confirmed;
ALTER TABLE "bookings"
  ADD CONSTRAINT bookings_no_overlap_confirmed
  EXCLUDE USING gist (
    tenant_id WITH =,
    resource_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (status = 'CONFIRMED' AND NOT uses_unit_capacity);

-- 6. Peak-concurrency guard for multi-unit resources. Peak = max SUM(quantity)
--    of CONFIRMED rows active at NEW.start_at or at any other row's start inside
--    (NEW.start_at, NEW.end_at); half-open [start, end) so back-to-back rows
--    never add up. Serialized with the same per-tenant advisory lock the app
--    takes (re-entrant in one transaction), so raw SQL paths are covered too.
--    INITIALLY IMMEDIATE: the violation surfaces on the offending statement
--    (mapped to SLOT_UNAVAILABLE) instead of at COMMIT.
CREATE OR REPLACE FUNCTION bookings_unit_capacity_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_cap INTEGER;
  v_peak INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.tenant_id::text || ':booking'));
  SELECT unit_capacity INTO v_cap FROM booking_resources WHERE id = NEW.resource_id;
  SELECT COALESCE(MAX(active.units), 0) INTO v_peak
  FROM (
    SELECT (
      SELECT SUM(o.quantity)
      FROM bookings o
      WHERE o.tenant_id = NEW.tenant_id
        AND o.resource_id = NEW.resource_id
        AND o.status = 'CONFIRMED'
        AND o.start_at <= pts.p
        AND o.end_at > pts.p
    ) AS units
    FROM (
      SELECT NEW.start_at AS p
      UNION
      SELECT b.start_at
      FROM bookings b
      WHERE b.tenant_id = NEW.tenant_id
        AND b.resource_id = NEW.resource_id
        AND b.status = 'CONFIRMED'
        AND b.start_at > NEW.start_at
        AND b.start_at < NEW.end_at
    ) AS pts
  ) AS active;
  IF v_peak > COALESCE(v_cap, 1) THEN
    RAISE EXCEPTION 'bookings_unit_capacity: resource unit capacity exceeded'
      USING ERRCODE = '23P01', CONSTRAINT = 'bookings_unit_capacity';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER bookings_unit_capacity_guard
  AFTER INSERT OR UPDATE OF status, quantity, resource_id, start_at, end_at, uses_unit_capacity ON "bookings"
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  WHEN (NEW.status = 'CONFIRMED' AND NEW.uses_unit_capacity)
  EXECUTE FUNCTION bookings_unit_capacity_guard();

-- 7. Capacity changes: never below the current / future peak, and the flag of
--    active + future CONFIRMED rows follows the new mode in the same
--    transaction (a switch to 1 unit then re-arms the GiST constraint).
CREATE OR REPLACE FUNCTION booking_resources_unit_capacity_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_peak INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.tenant_id::text || ':booking'));
  SELECT COALESCE(MAX(active.units), 0) INTO v_peak
  FROM (
    SELECT (
      SELECT SUM(o.quantity)
      FROM bookings o
      WHERE o.tenant_id = NEW.tenant_id
        AND o.resource_id = NEW.id
        AND o.status = 'CONFIRMED'
        AND o.start_at <= b.start_at
        AND o.end_at > b.start_at
    ) AS units
    FROM bookings b
    WHERE b.tenant_id = NEW.tenant_id
      AND b.resource_id = NEW.id
      AND b.status = 'CONFIRMED'
      AND b.end_at > now()
  ) AS active;
  IF v_peak > NEW.unit_capacity THEN
    RAISE EXCEPTION 'booking_resources_unit_capacity_peak: unit capacity is below the booked peak'
      USING ERRCODE = '23P01', CONSTRAINT = 'booking_resources_unit_capacity_peak';
  END IF;
  UPDATE bookings
  SET uses_unit_capacity = NEW.unit_capacity > 1
  WHERE tenant_id = NEW.tenant_id
    AND resource_id = NEW.id
    AND status = 'CONFIRMED'
    AND end_at > now()
    AND uses_unit_capacity IS DISTINCT FROM (NEW.unit_capacity > 1);
  RETURN NULL;
END;
$$;

CREATE TRIGGER booking_resources_unit_capacity_change
  AFTER UPDATE OF unit_capacity ON "booking_resources"
  FOR EACH ROW
  WHEN (OLD.unit_capacity IS DISTINCT FROM NEW.unit_capacity)
  EXECUTE FUNCTION booking_resources_unit_capacity_change();
