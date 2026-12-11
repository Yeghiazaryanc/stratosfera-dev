-- Sprint 2B: URL / spreadsheet knowledge import, Vision + bidirectional voice,
-- voice onboarding concierge, Smart Follow-Up + Review Booster.
-- No new tables: ENABLE + FORCE RLS from 0002 / 0003 is unchanged (column adds
-- do not affect row policies). `knowledge_sources.source_url` and the URL enum
-- value already exist since 0001.

-- 1. Enums (new value is not referenced in this migration; ADD VALUE inside a TX is fine on PG 12+)
ALTER TYPE "KnowledgeSourceType" ADD VALUE IF NOT EXISTS 'SPREADSHEET';

-- 2. ai_configs: voice replies + engagement automation
ALTER TABLE "ai_configs"
  ADD COLUMN "voice_reply_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "voice_id" TEXT NOT NULL DEFAULT 'alloy',
  ADD COLUMN "smart_follow_up_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "follow_up_delay_minutes" INTEGER NOT NULL DEFAULT 120,
  ADD COLUMN "review_booster_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "review_url" TEXT;

ALTER TABLE "ai_configs"
  ADD CONSTRAINT "chk_ai_configs_voice_id"
    CHECK ("voice_id" IN ('alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse')),
  ADD CONSTRAINT "chk_ai_configs_follow_up_delay"
    CHECK ("follow_up_delay_minutes" >= 5 AND "follow_up_delay_minutes" <= 1440),
  ADD CONSTRAINT "chk_ai_configs_review_url"
    CHECK ("review_url" IS NULL OR "review_url" ~ '^https?://');

-- 3. users: voice onboarding concierge completion (global table, not tenant-scoped)
ALTER TABLE "users" ADD COLUMN "onboarding_completed_at" TIMESTAMPTZ(3);

-- 4. messages: image / audio attachments + exact voice-reply metering
--    (content_type already carries IMAGE / AUDIO; AI voice replies keep TEXT + is_voice_reply)
ALTER TABLE "messages"
  ADD COLUMN "media_storage_key" TEXT,
  ADD COLUMN "media_mime_type" TEXT,
  ADD COLUMN "media_transcript" TEXT,
  ADD COLUMN "is_voice_reply" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "messages"
  ADD CONSTRAINT "chk_messages_media_kind"
    CHECK ("media_mime_type" IS NULL OR "content_type" IN ('IMAGE', 'AUDIO') OR "is_voice_reply" = true),
  ADD CONSTRAINT "chk_messages_media_pair"
    CHECK (("media_storage_key" IS NULL) = ("media_mime_type" IS NULL));

-- VIP monthly voice-reply metering (Sprint 3B)
CREATE INDEX "messages_tenant_id_voice_reply_created_at_idx"
  ON "messages"("tenant_id", "created_at") WHERE "is_voice_reply" = true;
