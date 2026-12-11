# Stratosfera — Architecture & Living Context

## 1. Product Scope
B2B Multi-Tenant AI Administrator for service businesses:
1. **Omnichannel Messaging:** WhatsApp Business Cloud API & Instagram Direct Messaging.
2. **Autonomous Booking:** Google Calendar real-time availability check and double-booking-safe appointment creation.
3. **Knowledge Base (RAG):** Business documents/FAQs indexed into PostgreSQL `pgvector` with hybrid (cosine + trigram) retrieval.
4. **AI Tone & Voice:** Configurable persona, rules, working hours, handoff triggers, and per-tenant token budget.
5. **Unified Inbox + Human Takeover:** Real-time conversation view with instant AI pause/resume and takeover race-condition guard.
6. **Live Test Chat Sandbox:** Isolated testing (`isSandbox = true`) using real tenant KB + AI config without polluting production analytics or inbox.
7. **Dashboard + ROI / After-Hours Analytics:** Automated revenue attribution (`estimatedValueMinor`), after-hours capture rate, AI resolution rate, and token cost tracking.

## 2. Locked Architectural Decisions
- **Runtime & Monorepo:** Node.js 22 LTS (ESM), pnpm workspaces, Express 5 + Pino + Zod (`apps/api`), Next.js App Router + Tailwind + shadcn/ui (`apps/web`).
- **Database:** PostgreSQL 16 + `pgvector` + `pg_trgm` + `btree_gist` + Prisma 6.x.
- **Tenant Isolation:** Defense-in-depth with PostgreSQL `FORCE ROW LEVEL SECURITY`, transaction-scoped `SET LOCAL app.current_tenant_id`, and non-superuser runtime role (`stratosfera_app`).
- **Async Pipeline:** BullMQ on Redis 7 with 3-second incoming message debounce per conversation, exponential backoff retries, and Dead-Letter Queue (DLQ).
- **Booking Consistency:** Postgres GiST exclusion constraint (`excl_bookings_no_overlap`) prevents concurrent slot collisions before creating Google Calendar events.
- **Auth:** HttpOnly/Secure/SameSite cookies + JWT access token (short TTL) + Refresh Token Rotation with reuse detection (`familyId`).

## 3. Language & Media Decisions
- **Languages (decided, Phase 1):** HY + RU + EN. Armenian is understood in both Armenian script and Latin transliteration (e.g. "barev, vaxy tex ka?", "gner@ inchqan en?"); the AI always replies in the customer's language, and translit customers get clean Armenian script (unless `AiConfig.systemPromptOverride` says otherwise). Detection heuristic lives in `apps/api/src/modules/ai/language.ts`; prompt rules in `prompt-builder.ts`. RAG keeps `vector(1536)` + `pg_trgm` hybrid search for Phase 2.
- **Vision / Audio (decided, Phase 1):** pluggable `MediaPreprocessor` with per-kind `MediaAdapter`s (`IMAGE | AUDIO | DOCUMENT`). With `AiConfig.visionEnabled = false` (default) or no adapter registered, media gets a polite configurable fallback and the LLM is not called. Vision (Phase 2) and Whisper (Phase 4) adapters plug in with zero core rewrites.
- **Knowledge Base & RAG (decided, Phase 2):**
  - **Storage:** pluggable `ObjectStorage` (`apps/api/src/lib/storage/`). `S3ObjectStorage` (AWS S3 / Cloudflare R2 via `S3_ENDPOINT`) when `S3_BUCKET` is set; otherwise `LocalFsObjectStorage` (`LOCAL_STORAGE_DIR`, default `.tmp/stratosfera-storage` relative to `apps/api`). Keys are server-generated (`tenants/{tenantId}/knowledge/{sourceId}/{uuid}.{ext}`), uploads capped at 10 MB. Local presigned URLs are **relative** (`/api/v1/knowledge/uploads/:token`, HMAC key derived via HKDF from `JWT_ACCESS_SECRET`, 5-min expiry, exact content type, streamed byte cutoff with temp-file cleanup) so uploads work through the Next.js rewrite from any device; tokens are redacted from request logs. S3 presigns sign the exact `Content-Type` + `Content-Length`.
  - **Pipeline:** `POST /knowledge/sources/presign` → client `PUT` → `POST /:id/confirm-upload` (or `POST /sources/faq` for text) → BullMQ `knowledge-indexing` (3 attempts, exponential backoff, per-source deduplication, DLQ `knowledge-indexing-dlq`) → worker process `apps/api/src/worker.ts` (`pnpm dev` starts API + worker + web). Worker: TX1 claim (`INDEXING`) → outside TX download / SHA-256 / magic-byte check / extract (`unpdf`, `mammoth`, strict UTF-8) / chunk (~1600 chars, 240 overlap, ≤ 200 chunks) / embed → TX2 replace chunks in 50-row batches + `READY`. Permanent failures (spoofed type, no text, corrupt file) skip retries; final failures persist a user-safe `errorMessage` only. Reindex while `INDEXING` → 409. TXT/MD uploads are stored as `MANUAL` sources (no enum change).
  - **Embeddings:** `EmbeddingProvider` — OpenAI `text-embedding-3-small` (1536-d, batches of 64, 20 s timeout) or deterministic `MockEmbeddingProvider` (Unicode feature hashing over HY/RU/EN words, stems, trigrams and Armenian/Cyrillic → Latin transliteration; shared `hashEmbedding()` in `packages/shared` so the demo seed and the mock match). Each provider declares a cosine relevance floor (OpenAI 0.25, mock 0.10).
  - **Retrieval:** hybrid — pgvector HNSW cosine top-15 + pg_trgm GIN top-15 (`%` at `similarity_threshold 0.08` **or** `<%` at `word_similarity_threshold 0.45`, both set transaction-locally; whole-string similarity alone is too low for short questions vs long chunks) fused with Reciprocal Rank Fusion (k = 60). Both queries run in one short `withTenantContext` TX **and** filter `tenant_id` explicitly. Sandbox retrieves only if the tenant has a READY source, degrades gracefully on failure, injects chunks inside `<knowledge_context>` (delimiter look-alikes neutralised; content treated as untrusted facts) and returns `telemetry.citations`.
- **LLM:** pluggable `LlmProvider` — `OpenAiLlmProvider` (native fetch, 20s timeout, USD-micros pricing) or deterministic `MockLlmProvider` when `OPENAI_API_KEY` is unset / `LLM_PROVIDER=mock`.

## 4. Design System (decided, Phase 2)
- `next-themes` class strategy: default **Light**, Light / Dark / System toggle (top bar + auth pages), `storageKey="stratosfera-theme"`. All colours are semantic CSS tokens in `apps/web/src/app/globals.css` (`:root` / `.dark`); components never use raw palette classes.
- **Light:** canvas `#F8FAFC`, card `#FFFFFF`, border `#E2E8F0`, primary teal `#0D9488` (hover `#0F766E`), success `#10B981`, AI bubble `#ECFDF5` / border `#A7F3D0`, customer bubble `#F1F5F9`, text `#0F172A` / `#475569` / `#64748B`.
- **Dark:** canvas `#0B1120`, card `#111827`, popover `#162033`, border `#1E293B`, primary `#14B8A6` (hover `#2DD4BF`), AI bubble `#064E3B` @ 40% / border `#065F46`, customer bubble `#1E293B`, text `#F8FAFC` / `#CBD5E1` / `#94A3B8`.
- Mobile-first (360 → 1440 px+): `lg+` fixed 64-unit sidebar, `< lg` sticky `h-14` header + focus-trapped `Sheet` drawer; `dvh` units only; inputs `text-base md:text-sm`; ≥ 44 px touch targets below `md`; dialogs `w-[calc(100vw-2rem)] max-w-lg max-h-[90dvh]`; lists render as cards below `md` and tables from `md`.

## 5. Delivery Roadmap & Status
- [x] **Phase 0:** Monorepo, Docker (PG+pgvector, Redis), Prisma Schema + RLS + Isolation Test, API/Web skeletons, Quality Gate & CI. _(verified green 2026-12-11; `Booking.startAt/endAt` are `timestamptz(3)` so `excl_bookings_no_overlap` can index `tstzrange`; `stratosfera_migrator` is `BYPASSRLS` so `resolve_channel_tenant` works under FORCE RLS)_
- [x] **Phase 1:** Auth (JWT + Refresh Rotation), Multi-Tenant Workspace RBAC, AI Tone & Services CRUD, Live Test Chat Sandbox. _(verified green 2026-12-11; refresh rotation row-locked with `SELECT … FOR UPDATE` + web single-flight refresh; sandbox send runs in 3 phases with no TX held across the LLM call; demo seed `pnpm --filter @stratosfera/db seed:demo` → `demo@stratosfera.io` / `DemoPass123!`)_
- [x] **Phase 2:** Knowledge Base upload (R2/S3 presigned URLs), chunking worker, pgvector hybrid retrieval, sandbox citations, Light/Dark Emerald design system + mobile-first shell. _(verified green 2026-12-11; `seed:demo` adds 2 READY HY/RU/EN sources for Aura Beauty Studio with mock embeddings — seeded sources have no stored file, so "Re-index" is disabled for them)_
- [ ] **Phase 3:** Google Calendar OAuth (encrypted tokens), availability engine, atomic booking tool-calling.
- [ ] **Phase 4:** Meta Webhooks (WhatsApp + Instagram), BullMQ debounce pipeline, Inbox SSE/WebSocket + Human Takeover.
- [ ] **Phase 5:** Dashboard ROI & After-Hours Analytics, Sentry, Production Docker/Nginx deploy & runbook.