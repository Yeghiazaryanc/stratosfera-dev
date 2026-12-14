# Stratosfera — Claude Code Operating Manual

## 1. Project Identity & Workspace
- Product: Stratosfera B2B Multi-Tenant AI Administrator SaaS (WhatsApp Business, Instagram Direct, Google Calendar, RAG Knowledge Base, Inbox + Human Takeover, Live Sandbox, ROI/After-Hours Analytics).
- Monorepo: `pnpm` workspaces.
  - `apps/web` — Next.js (App Router, RSC, Server Actions), Tailwind CSS, shadcn/ui.
  - `apps/api` — Node.js (ESM), Express 5, BullMQ, Pino, Zod.
  - `packages/db` — PostgreSQL 16 + pgvector + Prisma 6 + Row-Level Security (RLS).
  - `packages/shared` — Shared Zod schemas, API error contracts, domain constants.

## 2. Non-Negotiable Engineering Rules
- **Strict TypeScript:** Zero `any`, zero `@ts-ignore` / `@ts-expect-error`, zero unjustified `as X` casts.
- **No Hacks:** Never use `setTimeout` workarounds, empty `catch {}` blocks, or silent fallbacks. Solve root causes.
- **Boundary Validation:** Validate ALL external inputs (HTTP body/query/params, webhook payloads, env vars, BullMQ job payloads) with Zod schemas from `packages/shared`.
- **Logging & PII Hygiene:** Use Pino structured logger (`apps/api`). NEVER use raw `console.log` in backend code. Redact tokens, passwords, authorization headers, phone numbers, and emails from logs and error trackers.
- **Correlation ID:** Propagate `x-correlation-id` across Client -> API -> DB logs -> BullMQ jobs.
- **Error Contract:** Never leak stack traces or raw Prisma/Postgres errors to API clients. Map all errors through the unified error envelope (`code`, `message`, `fieldErrors`, `correlationId`).
- **Frontend Boundaries:** Keep Server State out of Zustand/client stores when RSC or query cache owns it. Avoid unnecessary `useEffect` for data fetching. Always implement loading, empty, error, retry, and double-submit protection states.

## 3. Multi-Tenant & Security Laws (CRITICAL)
- **RLS Mandatory:** Every query against tenant-scoped tables MUST execute inside `withTenantContext(tenantId, async (tx) => ...)` which runs `SET LOCAL app.current_tenant_id = $1` inside a transaction. NEVER run session-level `SET app.current_tenant_id` (causes cross-tenant leaks in connection pools).
- **Runtime DB Role:** App runtime MUST use `stratosfera_app` (`NOSUPERUSER NOBYPASSRLS`), never `postgres`.
- **Object-Level Auth (IDOR):** Even with RLS, verify RBAC role (`OWNER | ADMIN | AGENT`) before mutating settings, channels, billing, or team members.
- **Secrets at Rest:** OAuth tokens and API secrets stored in `channel_connections` MUST be encrypted with AES-256-GCM before DB write.
- **Webhooks:** Always verify HMAC signatures against raw request bytes BEFORE JSON parsing. Always deduplicate via unique DB constraint and enqueue async processing via BullMQ.
- **Redis Cost Safety:** Every Redis key MUST have an explicit TTL unless owned by BullMQ internals.

## 4. Git & Client Remote Safety (HARD STOP)
- Default working remote is `origin` (`stratosfera-dev`, private).
- **NEVER run `git push client ...`** under any circumstances. Pushing to `client` (`stratosfera-io/stratosfera`) is strictly a manual human step executed only after milestone payment.
- Never commit `.env`, credentials, or dump files.

## 5. Implementation Workflow & Quality Gate
- Work strictly within the active `[SPEC]` scope. Do not build future phases speculatively.
- Keep business logic modular and testable (dependency injection, pure functions separated from I/O).
- Before reporting any task complete, run and pass ALL checks:
  1. `pnpm typecheck`
  2. `pnpm lint`
  3. `pnpm test`
  4. `pnpm --filter @stratosfera/db prisma:validate` (when schema changes)
- Update `docs/CONTEXT.md` status section only when a milestone is verified green.

## Documentation Lookup
- Always use the `context7` MCP tools (`resolve-library-id` and `query-docs`) before writing or modifying code that relies on Next.js 16, React 19, Zod v4, Tailwind CSS v4, Prisma, BullMQ, or Resend APIs to verify current signatures and avoid deprecated patterns.