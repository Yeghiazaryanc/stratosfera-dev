-- Phase 2.5 Wave 3: 15 sub-template catalog, structured (editable) template
-- knowledge documents with generation-tracked re-indexing, service price status.
-- Purely additive: nullable columns or constant defaults (no table rewrite).
SET lock_timeout = '5s';

-- 1. Structured, editable template knowledge documents (one per template key + locale).
ALTER TABLE "knowledge_sources"
  ADD COLUMN "document" JSONB,
  ADD COLUMN "locale" TEXT,
  ADD COLUMN "template_key" TEXT,
  -- Bumped on every edit / promo toggle; the worker only swaps chunks for the
  -- latest generation. `indexed_generation < index_generation` = re-index pending
  -- while the source stays READY (zero-downtime RAG).
  ADD COLUMN "index_generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "indexed_generation" INTEGER,
  ADD COLUMN "hidden_line_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "edited_at" TIMESTAMPTZ(3);
ALTER TABLE "knowledge_sources"
  ADD CONSTRAINT "chk_knowledge_sources_locale"
    CHECK ("locale" IS NULL OR "locale" IN ('en', 'hy'));
ALTER TABLE "knowledge_sources"
  ADD CONSTRAINT "chk_knowledge_sources_template_key"
    CHECK ("template_key" IS NULL OR "template_key" ~ '^[a-z][a-z_]{1,39}$');
ALTER TABLE "knowledge_sources"
  ADD CONSTRAINT "chk_knowledge_sources_generations"
    CHECK ("index_generation" >= 0 AND "hidden_line_count" >= 0
           AND ("indexed_generation" IS NULL OR "indexed_generation" BETWEEN 0 AND "index_generation"));
ALTER TABLE "knowledge_sources"
  ADD CONSTRAINT "chk_knowledge_sources_document_shape"
    CHECK ("document" IS NULL OR jsonb_typeof("document") = 'object');
CREATE UNIQUE INDEX "knowledge_sources_tenant_template_locale_key"
  ON "knowledge_sources" ("tenant_id", "template_key", "locale")
  WHERE "template_key" IS NOT NULL;

-- 2. Service price status: UNSET (template placeholder) / FREE / SET.
ALTER TABLE "services"
  ADD COLUMN "price_status" TEXT NOT NULL DEFAULT 'SET';
ALTER TABLE "services"
  ADD CONSTRAINT "chk_services_price_status"
    CHECK ("price_status" IN ('SET', 'FREE', 'UNSET'));
ALTER TABLE "services"
  ADD CONSTRAINT "chk_services_price_status_amount"
    CHECK ("price_status" = 'SET' OR "price_minor" = 0);

-- 3. Which sub-template (and language) the workspace applied last.
ALTER TABLE "ai_configs"
  ADD COLUMN "applied_template_key" TEXT,
  ADD COLUMN "applied_template_locale" TEXT;
ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_applied_template_locale"
    CHECK ("applied_template_locale" IS NULL OR "applied_template_locale" IN ('en', 'hy'));
