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

## 3. Open Assumptions (Pending Client Confirmation)
- **Languages:** Assumed HY + RU + EN support (`vector(1536)` + `pg_trgm` hybrid search). Waiting on Karen's confirmation.
- **Vision / Media:** `Message` schema supports `IMAGE | AUDIO | DOCUMENT` and `mediaMetadata`, with `AiConfig.visionEnabled = false` by default. Waiting on Karen's confirmation.

## 4. Delivery Roadmap & Status
- [x] **Phase 0:** Monorepo, Docker (PG+pgvector, Redis), Prisma Schema + RLS + Isolation Test, API/Web skeletons, Quality Gate & CI. _(verified green 2026-12-11; `Booking.startAt/endAt` are `timestamptz(3)` so `excl_bookings_no_overlap` can index `tstzrange`; `stratosfera_migrator` is `BYPASSRLS` so `resolve_channel_tenant` works under FORCE RLS)_
- [ ] **Phase 1:** Auth (JWT + Refresh Rotation), Multi-Tenant Workspace RBAC, AI Tone & Services CRUD, Live Test Chat Sandbox.
- [ ] **Phase 2:** Knowledge Base upload (R2/S3 presigned URLs), chunking worker, pgvector hybrid retrieval.
- [ ] **Phase 3:** Google Calendar OAuth (encrypted tokens), availability engine, atomic booking tool-calling.
- [ ] **Phase 4:** Meta Webhooks (WhatsApp + Instagram), BullMQ debounce pipeline, Inbox SSE/WebSocket + Human Takeover.
- [ ] **Phase 5:** Dashboard ROI & After-Hours Analytics, Sentry, Production Docker/Nginx deploy & runbook.