-- Stratosfera PostgreSQL bootstrap. Executed as the `postgres` superuser:
--   * automatically by docker-entrypoint-initdb.d on first container start
--   * explicitly via `psql -f` in CI before `prisma migrate deploy`
-- Idempotent: safe to run multiple times.
--
-- Passwords come from env vars (psql \getenv, PG15+ client):
--   STRATOSFERA_MIGRATOR_PASSWORD, STRATOSFERA_APP_PASSWORD

\set ON_ERROR_STOP on
\getenv migrator_password STRATOSFERA_MIGRATOR_PASSWORD
\getenv app_password STRATOSFERA_APP_PASSWORD

-- Fail fast (ON_ERROR_STOP) if a password is empty.
SELECT 'DO $guard$ BEGIN RAISE EXCEPTION ''STRATOSFERA_MIGRATOR_PASSWORD and STRATOSFERA_APP_PASSWORD must be non-empty''; END $guard$'
WHERE :'migrator_password' = '' OR :'app_password' = ''
\gexec

-- 1. Roles ------------------------------------------------------------------
-- Migrator: owns schema/tables, used by DIRECT_URL for Prisma migrations only.
-- BYPASSRLS so SECURITY DEFINER lookups it owns (resolve_channel_tenant) are
-- not blocked by FORCE ROW LEVEL SECURITY. Never used at app runtime.
SELECT format(
  'CREATE ROLE stratosfera_migrator LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB BYPASSRLS PASSWORD %L',
  :'migrator_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stratosfera_migrator')
\gexec

-- App runtime role: strictly subject to RLS.
SELECT format(
  'CREATE ROLE stratosfera_app LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS PASSWORD %L',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stratosfera_app')
\gexec

-- Re-assert attributes on re-runs (password rotation / drift protection).
SELECT format('ALTER ROLE stratosfera_migrator LOGIN NOSUPERUSER BYPASSRLS PASSWORD %L', :'migrator_password') \gexec
SELECT format('ALTER ROLE stratosfera_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', :'app_password') \gexec

-- 2. Database & schema ownership -------------------------------------------
ALTER DATABASE stratosfera OWNER TO stratosfera_migrator;

\connect stratosfera

ALTER SCHEMA public OWNER TO stratosfera_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stratosfera_app;

-- 3. Extensions (superuser-only for `vector`; must exist BEFORE 0001_init,
--    which declares knowledge_chunks.embedding vector(1536)).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 4. Default privileges for every object the migrator creates later ---------
ALTER DEFAULT PRIVILEGES FOR ROLE stratosfera_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stratosfera_app;
ALTER DEFAULT PRIVILEGES FOR ROLE stratosfera_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO stratosfera_app;
ALTER DEFAULT PRIVILEGES FOR ROLE stratosfera_migrator IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO stratosfera_app;

-- 5. Explicit grants for objects that already exist (re-runs after migrate) --
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO stratosfera_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO stratosfera_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO stratosfera_app;
