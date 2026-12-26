-- Batch 5 (P1-6, P2-2): Google Calendar sync that repairs itself. Expand-only:
-- nullable columns or constant defaults, no new CHECK on an existing table, so
-- the previous release keeps working on this schema.
SET lock_timeout = '5s';

ALTER TABLE "bookings"
  -- Raised with every reschedule / cancel; a sync that loaded an older version is stale.
  ADD COLUMN "calendar_sync_version" INTEGER NOT NULL DEFAULT 0,
  -- When the sweeper may re-enqueue a PENDING_SYNC row (NULL: written before this
  -- release, due at once).
  ADD COLUMN "calendar_sync_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "calendar_sync_sweeps" INTEGER NOT NULL DEFAULT 0,
  -- Google calendar that holds the event (NULL: unknown, use the resource's calendar).
  ADD COLUMN "external_calendar_id" TEXT;

-- Plain CREATE INDEX for the same reasons as in 0013 (pre-launch table size).
CREATE INDEX "bookings_calendar_sync_due_at_idx"
  ON "bookings" ("calendar_sync_due_at" ASC NULLS FIRST)
  WHERE "calendar_sync_status" = 'PENDING_SYNC';

-- Narrow cross-tenant discovery for the calendar sweeper (RLS stays FORCEd on
-- bookings and channel_connections): ids only, oldest due first, bounded. The
-- per-tenant work then runs inside the tenant's own context.
CREATE OR REPLACE FUNCTION list_due_calendar_syncs(p_limit INTEGER)
RETURNS TABLE (tenant_id uuid, booking_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT b.tenant_id, b.id
  FROM bookings b
  WHERE b.calendar_sync_status = 'PENDING_SYNC'
    AND b.status IN ('CONFIRMED', 'CANCELLED')
    AND (b.calendar_sync_due_at IS NULL OR b.calendar_sync_due_at <= now())
    AND b.end_at > now()
    AND EXISTS (
      SELECT 1
      FROM channel_connections c
      WHERE c.tenant_id = b.tenant_id
        AND c.type = 'GOOGLE_CALENDAR'
        AND c.status = 'CONNECTED'
        AND c.encrypted_credentials IS NOT NULL
    )
  ORDER BY b.calendar_sync_due_at ASC NULLS FIRST
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
$$;

REVOKE ALL ON FUNCTION list_due_calendar_syncs(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_due_calendar_syncs(INTEGER) TO stratosfera_app;
