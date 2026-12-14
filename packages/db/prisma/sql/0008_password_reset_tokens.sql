-- Forgot / reset password flow.
-- password_reset_tokens is a global, pre-authentication table (like users and
-- refresh_tokens): the tenant is unknown when a reset is requested, so it has
-- no tenant RLS policy. Only the SHA-256 hex digest of each token is stored;
-- the raw token exists solely in the emailed link.

CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");
CREATE INDEX "password_reset_tokens_expires_at_idx" ON "password_reset_tokens"("expires_at");

ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime role (NOSUPERUSER NOBYPASSRLS). Default privileges already cover new
-- tables; granted explicitly so this migration is self-describing.
GRANT SELECT, INSERT, UPDATE, DELETE ON "password_reset_tokens" TO stratosfera_app;
