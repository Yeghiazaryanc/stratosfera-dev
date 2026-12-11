-- 1. Required Extensions
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 2. Hybrid Search Indexes for Knowledge Base (HNSW + Trigram)
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding_hnsw
  ON knowledge_chunks
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_content_trgm
  ON knowledge_chunks
  USING gin (content gin_trgm_ops);

-- 3. Double-Booking Protection (atomic overlap prevention at DB level)
ALTER TABLE bookings
  ADD CONSTRAINT chk_bookings_time_order CHECK (end_at > start_at);

ALTER TABLE bookings
  ADD CONSTRAINT excl_bookings_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =,
    calendar_resource_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (status IN ('PENDING', 'CONFIRMED'));

-- 4. Safe Helper Functions for Session Context (fail-closed -> returns NULL if unset)
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

-- 5. Narrow SECURITY DEFINER Lookup for Incoming Webhooks (returns ONLY tenant_id, zero secrets)
CREATE OR REPLACE FUNCTION resolve_channel_tenant(
  p_type text,
  p_external_account_id text
) RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id
  FROM channel_connections
  WHERE type::text = p_type
    AND external_account_id = p_external_account_id
    AND status <> 'DISCONNECTED'
  LIMIT 1;
$$;

-- 6. Enable & FORCE Row-Level Security on ALL Tenant-Scoped Tables
-- FORCE ensures even table owner respects RLS if mistakenly used
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_self_isolation ON tenants
  USING (id = app_current_tenant_id())
  WITH CHECK (id = app_current_tenant_id());

-- TenantMember allows either current tenant context OR user reading own memberships at login
ALTER TABLE tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_members FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_members_isolation ON tenant_members
  USING (
    tenant_id = app_current_tenant_id()
    OR user_id = app_current_user_id()
  )
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Standard strict tenant isolation macro applied to all remaining tenant tables
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'channel_connections',
    'ai_configs',
    'knowledge_sources',
    'knowledge_chunks',
    'contacts',
    'conversations',
    'messages',
    'services',
    'bookings',
    'ai_usage_logs',
    'webhook_events',
    'audit_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
         USING (tenant_id = app_current_tenant_id())
         WITH CHECK (tenant_id = app_current_tenant_id());',
      tbl
    );
  END LOOP;
END $$;