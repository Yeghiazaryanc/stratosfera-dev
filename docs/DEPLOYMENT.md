# Stratosfera — Production Deployment (US East)

Everything runs in or next to **Northern Virginia**, so the browser → API → database path stays inside one metro area (single-digit ms between hops):

| Layer | Service | Region | Notes |
| --- | --- | --- | --- |
| Web (Next.js) | Vercel | `iad1` (Washington, D.C.) | SSR + `/api/v1/*` rewrite to the API |
| API + worker + Redis | Hetzner Cloud VPS (Docker Compose) | `ash` (Ashburn, VA) | Caddy TLS edge, BullMQ |
| PostgreSQL 16 + pgvector | Neon | `aws-us-east-1` | pooled runtime role, direct migrator role |
| Object storage | Cloudflare R2 (or S3 `us-east-1`) | auto / us-east-1 | knowledge files, media |
| Email | Resend | — | domain `stratosfera.io` |
| Billing | Paddle Billing v2 (Merchant of Record) | — | webhook → API |

```
Browser ──HTTPS──▶ Vercel iad1 (Next.js) ──rewrite /api/v1/*──▶ Caddy :443 ─▶ api:4000 ─┬─▶ Neon (pooled, stratosfera_app)
Meta / Paddle webhooks ──HTTPS──────────────────────────────▶ Caddy :443 ─▶ api:4000 ─┤
                                                                     worker (BullMQ) ─┴─▶ redis (private network)
```

The browser only talks to Vercel. The API is reached directly only by Vercel's rewrite and by the Meta and Paddle webhooks.

---

## 1. Prerequisites

- DNS for `stratosfera.io`, with permission to add A, CNAME, TXT and MX records.
- Accounts: Vercel, Neon, Hetzner Cloud, Cloudflare (R2), Resend, OpenAI, Meta for Developers (app in Live mode), Paddle (sandbox first, then live).
- A team mailbox for ACME notices, feedback and alerts. **Never use a personal address in env files or git.**
- Locally: Docker 24+ and `pnpm` 9.15.

## 2. Neon PostgreSQL (`aws-us-east-1`)

1. Create the project **in region AWS US East 1 (N. Virginia)** with PostgreSQL 16, database `stratosfera`.
2. Enable pgvector: `CREATE EXTENSION IF NOT EXISTS vector;` (the migrations also run it).
3. Create the two roles. The runtime role **must not bypass RLS**:

   ```sql
   -- schema owner: runs migrations only (DIRECT_URL)
   CREATE ROLE stratosfera_migrator LOGIN PASSWORD '<strong-1>' BYPASSRLS;
   GRANT ALL ON DATABASE stratosfera TO stratosfera_migrator;
   GRANT ALL ON SCHEMA public TO stratosfera_migrator;

   -- application runtime (DATABASE_URL): RLS is always enforced
   CREATE ROLE stratosfera_app LOGIN PASSWORD '<strong-2>' NOSUPERUSER NOBYPASSRLS;
   GRANT CONNECT ON DATABASE stratosfera TO stratosfera_app;
   GRANT USAGE ON SCHEMA public TO stratosfera_app;
   ```

   The migrations grant table and function privileges to `stratosfera_app`. These include `EXECUTE` on the `SECURITY DEFINER` resolvers `resolve_channel_connection_tenant` and `resolve_subscription_tenant_by_paddle`.
4. Connection strings:
   - `DATABASE_URL` uses the **pooled** host (`-pooler`), `stratosfera_app`, `sslmode=require&pgbouncer=true&connection_limit=15&pool_timeout=15`. RLS uses `SET LOCAL` inside transactions only, so it is safe with PgBouncer transaction pooling.
   - **Why these pool settings:**
     - Without `connection_limit`, Prisma sizes each process's pool at `cpus * 2 + 1`, which is 5 on the 2-vCPU CPX11. It is too tight for the worker, which runs 12 BullMQ consumers (`meta-inbound` and `ai-reply-debounce` alone at concurrency 5 each), alongside API traffic. A pool that small queues work and ends in `P2024` pool timeouts.
     - `connection_limit=15` per process means api + worker open 30 client connections to Neon's PgBouncer pooler. The pooler multiplexes them onto a small set of server connections, so 15 per process is handled cleanly.
     - `pool_timeout=15` (Prisma's default is 10 s) gives short bursts a little more slack before `P2024`, without hiding a real outage.
     - `pgbouncer=true` is mandatory with the `-pooler` host: it turns off named prepared statements, which PgBouncer transaction mode does not support.
     - Evidence: the full-stack stress suite (`pnpm stress`, see `apps/api/scripts/stress-test.ts`) ran about 1,970 req/s from 40 concurrent users with 0 `P2024` and p95 36 ms. Re-run it after changing these values.
   - **Role check at startup:** in production the API and the worker exit with code 1 if the `DATABASE_URL` role is a superuser, has `BYPASSRLS`, or cannot be checked (including when Postgres is unreachable). Set `ENFORCE_NON_BYPASS_RLS=true` to enforce the same check elsewhere; `false` does not disable it in production.
   - `DIRECT_URL` uses the **direct** host, `stratosfera_migrator`, `sslmode=require`. It is used only by the `migrate` container. Compose reads one env file for all containers, so `docker-compose.cpx11.yml` empties it for `api` and `worker`. Without that overlay they do receive it.
5. Enable **Point-in-time restore** (at least 7 days of history) and note the project ID for rollbacks (§9).

## 3. Hetzner VPS (`ash`, Ashburn)

1. Create a server in **Location: Ashburn, VA (`ash`)**: CPX11 (2 vCPU / 2 GB), Ubuntu 24.04, your SSH key, IPv4 + IPv6. The limits in `docker-compose.cpx11.yml` are made for this size.
2. Hetzner Cloud **Firewall**: inbound `22/tcp` (your IPs only), `80/tcp`, `443/tcp`, `443/udp` (HTTP/3). Block everything else. Redis has **no published port**.
3. Harden the host:

   ```bash
   adduser deploy && usermod -aG sudo deploy      # set a password: sudo asks for it
   install -d -o deploy -g deploy /opt/stratosfera
   # copy your key to /home/deploy/.ssh/authorized_keys, then in /etc/ssh/sshd_config:
   #   PermitRootLogin no / PasswordAuthentication no
   # First check in a second terminal that `ssh deploy@<server>` and `sudo true` work.
   systemctl restart ssh
   apt-get update && apt-get -y upgrade && apt-get -y install unattended-upgrades fail2ban
   curl -fsSL https://get.docker.com | sh && usermod -aG docker deploy
   docker compose version   # must be v2.24.4 or newer: older versions do not know `!reset`
   ```

   Memory settings for the 2 GB server. The swap is for the operating system only; containers get none.

   ```bash
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
   echo '/swapfile none swap sw 0 0' >> /etc/fstab
   printf 'vm.swappiness=10\nvm.overcommit_memory=1\n' > /etc/sysctl.d/99-stratosfera.conf
   sysctl --system   # overcommit_memory=1 lets Redis fork for its AOF rewrite
   ```

4. DNS: `A api.stratosfera.io → <VPS IPv4>` and `AAAA → <VPS IPv6>`. Caddy obtains the certificate on first start.
5. As `deploy`:

   ```bash
   git clone <private-repo-url> /opt/stratosfera && cd /opt/stratosfera
   cp .env.production.example .env.production && chmod 600 .env.production
   # fill every <placeholder>; REDIS_PASSWORD must be hex (openssl rand -hex 32)
   ```

6. Let the server pull the private images: create a GitHub token (classic) with only the `read:packages` scope, then run `docker login ghcr.io -u <github-user>` as `deploy` and paste the token when asked.

## 4. Pull, migrate, start

**Images are built by GitHub Actions, never on the server:** a build needs more memory than it has. `.github/workflows/release.yml` runs for `v*` tags or by hand (Actions → Release images → Run workflow) and pushes `ghcr.io/yeghiazaryanc/stratosfera/{api,worker,migrate}:<short-sha>` for `linux/amd64`.

Set in `.env.production`: `STRATOSFERA_REGISTRY=ghcr.io/yeghiazaryanc/stratosfera` and `STRATOSFERA_TAG=<short-sha>`. Compose refuses to start without them, so nothing runs `latest` by accident.

```bash
cd /opt/stratosfera
export COMPOSE="docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.cpx11.yml"

$COMPOSE --profile migrate pull                  # api, worker, migrate, redis, caddy
$COMPOSE --profile migrate run --rm migrate      # prisma migrate deploy (DIRECT_URL)
$COMPOSE up -d                                   # redis → api (healthy) → caddy, worker
$COMPOSE ps                                      # all services "healthy" / "running"
curl -fsS https://api.stratosfera.io/health/ready
```

What the stack provides:

- **Images** (`Dockerfile`):
  - `node:22-bookworm-slim` with `openssl` + `ca-certificates`, runs as the non-root `node` user, `NODE_ENV=production`.
  - `api` runs `node dist/index.js`. Its HEALTHCHECK is `/health/live`, and compose additionally checks `/health/ready` (DB + Redis).
  - `worker` runs `node dist/worker.js`. Its HEALTHCHECK is a Redis ping.
- **Caddy** (`infra/caddy/Caddyfile`):
  - automatic HTTPS, `request_body max_size 12MB`, `flush_interval -1` so Live Inbox SSE events are never buffered
  - HSTS / nosniff
  - JSON access logs with query strings, cookies, `Authorization` and webhook signatures removed
- **Redis:**
  - `redis:7.4-alpine` with AOF (`everysec`), `noeviction` (BullMQ must never lose jobs) and `maxmemory 160mb` from the CPX11 overlay (256 MB without it)
  - on a server that already runs, check `used_memory` first; above 110 MB, do not lower `maxmemory` yet
  - the password is kept in a private config file, never in argv; the healthcheck authenticates via `REDISCLI_AUTH`
  - attached only to the `internal: true` backend network
- **Graceful shutdown:** the API answers the requests in flight, cuts Live Inbox streams at once (browsers reconnect) and gives up after 10 s. The worker finishes its running jobs and gives up after 30 s; its `stop_grace_period` is 40 s, so Docker never kills it first.
- **`TRUST_PROXY=1`:** exactly one proxy hop (Caddy), so `req.ip` is whoever connected to Caddy. Caddy discards an `X-Forwarded-For` sent by the client. Raise the value only if you add another trusted hop (e.g. Cloudflare proxy → `2`).
- **Client IP for the login limits:** browser requests reach Caddy from Vercel, so `req.ip` is a Vercel address there. The web app therefore sends the visitor's IP in `x-stratosfera-client-ip`, signed with `EDGE_PROXY_SECRET`. Without a valid signature the API falls back to `req.ip`, so a direct caller is limited by its own address and cannot claim another.
  - `EDGE_PROXY_SECRET` is required in production (32+ characters, `openssl rand -hex 32`) and must be **the same value on the VPS and in Vercel**. If the values differ, all visitors share a few Vercel addresses and hit the login limit together; the API logs `security.client_ip_signature_invalid`.
  - The two clocks may differ by at most 2 minutes. Keep NTP on (Ubuntu's default).
  - Direct IPv6 connections may appear as the Docker bridge address, depending on the Docker network setup. This affects only direct callers, not visitors of the web app.

Logs: `$COMPOSE logs -f api worker` (Pino JSON with `correlationId`, PII redacted). Docker rotates them (`10m × 5`).

### Memory budget on the CPX11

A container above its limit is killed and restarted, because containers get no swap. Highest use in the local load test (built images, 2 cores, file cache not counted because the kernel can drop it):

| Service | Limit | Mixed load, 200 live streams, hostile files | 5 voice notes of 12 MB while indexing PDFs | 5 uploads of 10 MB during an import |
|---|---|---|---|---|
| API | 704 MB | 60% | 20% | 79% |
| Worker | 576 MB | 67% | 74% | 20% |
| Redis | 320 MB | 6% | 6% | 7% |
| Caddy | 128 MB | 52% | 13% | 25% |

- All four together stayed below 900 MB.
- Both processes grow during the first 25 minutes and then stayed level (40-minute run: API about 220 MB, worker about 155 MB). The soak's trend check, which compares the second quarter with the last, can fail because of that. In the 2 h run, judge a leak by minutes 60-90 against 90-120, plus the live heap.
- Each process analyses one photo or voice note at a time. Without that, five 12 MB voice notes killed a 512 MB worker.
- These numbers come from an ARM laptop. Repeat `s2`, `s3` and the 2 h soak on a real CPX11 before launch.

**Repeating the load test** (never in the Compose project of the live stack): start the stack as described at the top of `docker-compose.loadtest.yml`, then from `apps/api` run `LOADTEST_STORAGE=<same folder> npx tsx scripts/soak-test.ts s2`. The other scenarios are listed at the top of that script; `soak` runs for `SOAK_MINUTES` (default 120). Recreate the containers before each scenario.

## 5. Vercel (`iad1`)

1. Import the repo. Root directory `apps/web`, framework Next.js, install command `pnpm install --frozen-lockfile`, build command `pnpm --filter @stratosfera/web build`.
2. **Settings → Functions → Region: `iad1` (Washington, D.C., USA East)**.
3. Environment (Production):
   - `API_INTERNAL_URL=https://api.stratosfera.io`, the target of the `/api/v1/*` rewrite. Cookies stay first-party on `stratosfera.io`.
   - `EDGE_PROXY_SECRET`, the same value as on the VPS (§4). Mark it **Sensitive**. Production builds fail without it.
   - Keep **Automatically expose System Environment Variables** on. The app signs visitor IPs only when `VERCEL=1`, and the build check needs `VERCEL_ENV`. If they are missing, nothing is signed and there is no error.
4. Domains: `stratosfera.io` (+ `www` → redirect). The API's `WEB_ORIGIN` must equal this exact origin.
5. **Google Calendar:** set `GOOGLE_REDIRECT_URI=https://stratosfera.io/api/v1/integrations/google/callback` on the VPS and add the same URI in Google Cloud → Credentials → OAuth client. It must be on the **web** origin, not `api.stratosfera.io`: the callback checks a cookie that the browser only sends there. In production the API refuses to start if its origin differs from `WEB_ORIGIN`.

## 6. Resend (transactional email)

1. Add the domain `stratosfera.io` in Resend (region `us-east-1`).
2. Create the DNS records exactly as Resend shows them:
   - **SPF:** `TXT send.stratosfera.io "v=spf1 include:amazonses.com ~all"` plus the `MX send` record Resend lists.
   - **DKIM:** `TXT resend._domainkey.stratosfera.io` (the value from the dashboard).
   - **DMARC:** `TXT _dmarc.stratosfera.io "v=DMARC1; p=quarantine; rua=mailto:<dmarc-reports-mailbox>"`. Start with `p=none` for a week if other senders exist.
3. Wait for **Verified**, then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM="Stratosfera <noreply@stratosfera.io>"`, and `FEEDBACK_TO_EMAIL=<team feedback mailbox>`.

## 7. Meta (WhatsApp Cloud API + Instagram)

- **Webhook callback URL:** `https://api.stratosfera.io/api/v1/webhooks/meta`
- **Verify token:** the value of `META_WEBHOOK_VERIFY_TOKEN`.
- **Fields:** WhatsApp `messages`, `smb_message_echoes` (Coexistence); Instagram `messages`, `messaging_postbacks`.
- Signatures (`X-Hub-Signature-256`) are verified with `META_APP_SECRET` over the raw bytes. A wrong secret means every delivery gets `401`, which is visible in Meta's webhook log.
- **One account, one workspace.** Connecting a number or Instagram account first asks Meta whether the supplied token really manages it. Only then does the workspace claim it. Disconnecting, or switching to another account, releases the claim so that another workspace can connect it. In the database a released row has `external_account_id = 'released:<row id>'`.
- Create and approve the Utility templates `META_REMINDER_TEMPLATE_NAME` and `META_REVIEW_TEMPLATE_NAME` (en_US, ru, hy) before you enable reminders.

## 8. Paddle Billing v2

1. **Catalog:** one product per plan, each with a **monthly USD price**: Starter $79, Pro $99, Business VIP $149. Put the three `pri_…` ids into `PADDLE_PRICE_STARTER|PRO|BUSINESS_VIP`. These amounts must match `packages/shared/src/plans.ts`.
2. **Developer tools → Authentication:**
   - an **API key** (`PADDLE_API_KEY`) with `subscription.read`, `subscription.write`, `transaction.read`, `transaction.write`, and write access to customers and customer portal sessions. Without `transaction.*` or `subscription.read`, checkout answers `503`
   - a **client-side token** (`PADDLE_CLIENT_TOKEN`), which is public and used by Paddle.js
3. **Developer tools → Notifications → New destination:**
   - URL `https://api.stratosfera.io/api/v1/webhooks/paddle`, type *webhook*
   - events: `subscription.created`, `subscription.activated`, `subscription.updated`, `subscription.trialing`, `subscription.past_due`, `subscription.paused`, `subscription.resumed`, `subscription.canceled`, `transaction.completed`
   - copy the **secret key** into `PADDLE_WEBHOOK_SECRET`
4. **Checkout settings:** add `stratosfera.io` as an approved domain. Set the default payment link to `https://stratosfera.io/billing`.
5. Set `BILLING_PROVIDER=paddle` and `PADDLE_ENV=sandbox`, test end to end with Paddle's test cards, then switch to `production` with the live key, token, secret and price ids.

How it is secured:

- The webhook verifies `Paddle-Signature` (`ts=…;h1=…`, HMAC-SHA256 over `ts:rawBody`, constant-time compare, ±5 min replay window) **before** parsing.
- Each `event_id` is recorded once in `billing_webhook_events` (append-only), so retries are no-ops.
- Tenants are resolved in a fixed order: the stored Paddle subscription id, then the checkout's `custom_data` when its HMAC `tenantSig` verifies, then the stored Paddle customer id, and only if exactly one workspace has it. A customer id shared by several workspaces is never guessed: the event counts as having no linkable tenant.
- A customer portal session covers the whole Paddle customer, and Paddle reuses a customer by checkout email. `POST /billing/portal` therefore answers `409` unless exactly one workspace holds the customer id. Workspaces that share one can still cancel an ACTIVE or PAST_DUE subscription from `/billing`; handle anything else in the Paddle dashboard.
- Events older than `last_paddle_event_at` are skipped. Only `subscription.*` events advance it. An ACTIVE or PAST_DUE subscription is never re-pointed to a different Paddle subscription.
- An event with an unmapped price or no linkable tenant is logged as an error, **not** recorded, and answered `500`, so Paddle redelivers it: live accounts up to 60 times over about 2 days, sandbox 3 times in about 2 minutes. Fix the cause, then replay the notification from Paddle if the retries have run out.
- **Exception for unmapped prices:** a cancellation, pause or missed payment (`subscription.canceled`, `subscription.paused`, `subscription.past_due`, or `subscription.updated` with one of those statuses) still applies its status. The plan is kept, a warning is logged, and the event is recorded and answered `200`.
- **Never remove or replace a `PADDLE_PRICE_*` id while subscribers are still on it.** Each plan maps to one price id. Without the mapping, a subscriber who misses a payment and then pays stays `PAST_DUE` with AI replies paused, because the event that reactivates them is answered `500`. If a price must change, do it in a quiet period, because the app has no switch to pause checkouts and keeps using the old price until the variable changes: move every subscriber to the new price in Paddle, change the variable and recreate the `api` container right away (a plain restart does not reload it), then check for subscribers still on the old price and replay the notifications that were answered `500`.
- An event whose `custom_data` claims a tenant without a valid signature, and whose subscription id is not known yet, is logged with `security: true`, never linked (not by customer id either), and answered `200`. Changing `JWT_ACCESS_SECRET` invalidates signatures of checkouts already in progress. Paddle does not retry these, and a replay fails while the signature is invalid, so alert on `security: true`. After changing the secret, follow "Changing `JWT_ACCESS_SECRET`" below. Never restore a secret that was rotated because it leaked.
- **Mock billing never runs in production.** With `NODE_ENV=production`, the API and the worker refuse to start unless all `PADDLE_*` values are set. This includes staging, which uses the same Compose file: give it Paddle **sandbox** credentials.
- **One payable checkout per workspace.** The API creates the Paddle transaction and stores its id in `subscriptions.pending_checkout_transaction_id`. Every tab gets the same one until it is paid or canceled. If Paddle cannot be reached, checkout answers `503` and creates nothing.

**Runbook: `alert: duplicate_subscription`** (a workspace may have two live subscriptions). The app keeps the first one and never cancels or refunds by itself.

1. Take the workspace id and both `sub_…` ids from the log line and open both subscriptions in Paddle.
2. Check in the database which one is linked: `SELECT paddle_subscription_id, plan, status FROM subscriptions WHERE tenant_id = '<id>';` (as `stratosfera_migrator`).
3. If only the **linked** one is live, stop: a late event of an old subscription raised the alert.
4. Otherwise the customer is paying for a subscription the app does not use. In Paddle, cancel the one that is **not** linked with immediate effect, and refund its payment.
5. Tell the customer. If the linked one is live, they change the plan on `/billing`. If it is not, they check out again there.

**Runbook: `alert: billing_payment_unapplied`** (Paddle has the money, the plan is still not active after 15 minutes, and checkout answers `409`). It is logged only when someone tries to check out again. The 15 minutes count from the creation of the checkout, so paying an old one can raise it for a few seconds: if `/billing` shows the plan as active, stop.

1. In Paddle, open the transaction from the log line, then its subscription, and look at the notifications sent for it.
2. Failed with `500`: fix the cause (usually an unmapped price), then replay them. Never sent: check the notification destination.
3. Answered `200` with `security: true` in the API log: the signature is invalid. Continue with step 2 of the next section.
4. The subscription of that transaction is already **canceled** in Paddle: a replay changes nothing and checkout would answer `409` forever. Run the `UPDATE` from step 2 of the next section for this workspace.

**Changing `JWT_ACCESS_SECRET`.** Open checkouts carry a signature made with the old secret. Paying one would not activate the plan.

1. Right after the change, list them as `stratosfera_migrator` and cancel each one that is still unpaid in Paddle. The next checkout then creates a new transaction:

   ```sql
   SELECT tenant_id, pending_checkout_transaction_id FROM subscriptions
    WHERE pending_checkout_transaction_id IS NOT NULL;
   ```

2. For one that was already paid, the subscription needs a newly signed `custom_data`. Do steps 2-4 in one go, together with the customer: until step 4 is done, the app does not know about the payment and would let them pay again. Release the stored checkout, and only for that workspace:

   ```sql
   UPDATE subscriptions
      SET pending_checkout_transaction_id = NULL, pending_checkout_price_id = NULL, pending_checkout_at = NULL
    WHERE tenant_id = '<id>' AND pending_checkout_transaction_id = '<paid txn id>';
   ```

3. Ask the OWNER to press Upgrade once and close the payment window **without paying**. In Paddle, copy the `custom_data` of the new transaction and cancel that transaction.
4. Write the copied `custom_data` to the paid subscription. Paddle sends `subscription.updated`, which activates the plan.

## 9. Zero-downtime releases & rollback

Migrations follow **expand → deploy → contract**: a release may only *add* nullable or defaulted columns, tables, indexes (`CREATE INDEX CONCURRENTLY` for large tables) and functions. Drops and renames ship in a *later* release, once no running image reads them.

Wait until the release workflow has pushed the images (§4), then:

```bash
cd /opt/stratosfera && git fetch && git checkout <release-tag>
# set STRATOSFERA_TAG=<short-sha> of that tag in .env.production; note the previous value
$COMPOSE --profile migrate pull
# 1. Safety net: a Neon branch from "now" (instant, copy-on-write)
#    Neon console → Branches → Create branch "pre-<release-tag>"  (or: neonctl branches create --name pre-<tag>)
# 2. Expand-only schema change
$COMPOSE --profile migrate run --rm migrate
# 3. Roll the processes
$COMPOSE up -d --no-deps worker
$COMPOSE up -d --no-deps api
#    Only if infra/caddy/Caddyfile changed (a few seconds of downtime):
$COMPOSE up -d --no-deps --force-recreate caddy
$COMPOSE ps && curl -fsS https://api.stratosfera.io/health/ready
# 4. Free disk space: keep the last 3 releases for a rollback, remove older ones by name
docker image ls 'ghcr.io/yeghiazaryanc/stratosfera/*'
docker image rm ghcr.io/yeghiazaryanc/stratosfera/{api,worker,migrate}:<old-short-sha>
```

During `up -d api` Caddy holds new requests for up to 10 s and connects as soon as the new container answers (`lb_try_duration` in the Caddyfile). It only repeats failed connection attempts: a request that already reached the API is never sent a second time, except a `GET`.

- **Do not go back to Caddy 2.8.** There a `POST` or `PATCH` that arrives during the swap still gets a 502 (measured: 2-3 of 200 webhooks). The image is pinned to `2.11.9-alpine`; repeat scenario `s6` before changing it.
- **A rare 502 remains:** a `POST` sent in the instant the old API closes its idle connections (measured: 2 of about 1,800 webhooks over 9 swaps). Caddy cannot know whether the API got it, so it does not send it again.
- If the container needs longer than 10 s, everyone gets an error. Meta and Paddle send failed webhooks again, and duplicates are absorbed by the idempotency ledgers; a user has to repeat the action.

**Rollback:**

1. **Code only (the usual case):** set `STRATOSFERA_TAG` to the previous short SHA → `$COMPOSE up -d --no-deps worker api`. An added column with a default does not disturb the previous image. **A new CHECK constraint can:** an image older than migrations `0010` / `0011` needs the SQL below first.
2. **Data or schema damage:** in Neon, **restore** the branch to the point in time before the release (or promote the `pre-<release-tag>` branch), then roll back the code as in step 1. Paddle and Meta events received since then are re-delivered when you replay them from their dashboards.
3. Never hand-edit `_prisma_migrations`. To revert a schema change, write a new forward migration.

**Rolling back to an image older than `0010` / `0011`.** That code does not know timed pauses or price statuses, so "Resume AI" on a paused conversation and price edits of unpriced services fail on a CHECK. Stop `api` and `worker`, run this as `stratosfera_migrator`, then start the old image:

```sql
-- Note these first: the old code shows them with a price of 0.
SELECT id, tenant_id, name, price_status FROM services WHERE price_status <> 'SET';

BEGIN;
-- Pauses that have ended go back to the AI ...
UPDATE conversations
   SET mode = 'AI', ai_paused_until = NULL, handoff_reason = NULL, human_takeover_at = NULL
 WHERE ai_paused_until <= now();
-- ... and running ones become permanent handovers (staff resume them by hand).
UPDATE conversations SET ai_paused_until = NULL WHERE ai_paused_until IS NOT NULL;
UPDATE services SET price_status = 'SET' WHERE price_status <> 'SET';
COMMIT;
```

**Release with migration `0016_send_idempotency`** (reminders and agent replies are sent at most once):

- Order: migration, `worker` and `api`, then the web app. The old web app keeps working, but its replies carry no key, so a repeated request is not recognised yet.
- The migration locks `bookings`, `tenants` and `messages` briefly and gives up after 5 s. If it fails, nothing is applied; run `prisma migrate resolve --rolled-back 0016_send_idempotency` as the migrator, then migrate again.
- Rolling the code back needs no SQL. The old code ignores the new table and column, so duplicate sends are possible again.

**Release with migration `0015_pending_checkout`** (one payable checkout per workspace):

- First give the Paddle API key the permissions in §8.
- Order: migration, `worker` and `api`, then the web app. Until the web app is updated, checkout shows an error and charges nothing.
- The migration locks `subscriptions` briefly and gives up after 5 s. If it fails, nothing is applied; run `prisma migrate resolve --rolled-back 0015_pending_checkout` as the migrator, then migrate again.
- Rolling the code back needs no SQL, but the web app must go back too. The old code can again sell two subscriptions to one workspace.
- **Before rolling forward again**, look at every row with a `pending_checkout_transaction_id` (query in §8), because the old code does not clear it. If that transaction is completed in Paddle and its subscription is linked or already canceled, clear the three columns with the `UPDATE` in §8. If it is still unpaid, leave it: clearing it would make a second purchase possible.

**Release with migration `0014_calendar_sync_sweeper`** (calendar sync that repairs itself):

- It locks `bookings` briefly and gives up after 5 s. If it fails, nothing is applied; run `prisma migrate resolve --rolled-back 0014_calendar_sync_sweeper` as the migrator, then migrate again.
- Rolling the code back works without SQL; the old calendar bugs return. **Before rolling forward again**, stop `api` and `worker` and run `UPDATE bookings SET external_calendar_id = NULL WHERE external_calendar_id IS NOT NULL;` as `stratosfera_migrator`, because the old code moves events without updating that column.
- Within 5 minutes of the start, the sweeper picks up every booking that was left out of sync earlier.

**First release with migration `0012_ai_turn_reliability`** (AI reply state moves from Redis to Postgres):

- **Drain the old reply jobs first.** The new worker treats jobs created by the old one as superseded, so a customer whose message is waiting in the debounce window would get no AI reply (the message stays in the Inbox). Stop `api`, wait until `meta-inbound` and `ai-reply-debounce` have no delayed, waiting or active jobs (normally under a minute), stop `worker`, run the migration, then start the new `worker` and `api`. Meta redelivers the webhooks it could not deliver meanwhile.
- **Migrating with both processes stopped also avoids lock conflicts.** `0012` locks `conversations` and `messages` and gives up after 5 s. If it does fail, nothing is applied, but Prisma refuses further migrations until you run `prisma migrate resolve --rolled-back 0012_ai_turn_reliability` as the migrator; then run the migration again.
- **Rolling the code back works** with the new schema, but returning customers can again go unanswered after a quiet period, which is the bug this release fixes.
- **Before rolling forward again**, clear the turns the old code has already handled, or the sweeper may answer them a second time. Run as `stratosfera_migrator`, with the worker stopped:

  ```sql
  UPDATE conversations
     SET ai_answered_generation = ai_generation, ai_pending_generation = NULL,
         ai_pending_due_at = NULL, ai_pending_sweeps = 0,
         ai_lease_token = NULL, ai_lease_expires_at = NULL
   WHERE ai_pending_generation IS NOT NULL OR ai_lease_token IS NOT NULL;
  ```

**First release with the signed client IP** (no migration):

1. Set `EDGE_PROXY_SECRET` on the VPS and in Vercel, and check `GOOGLE_REDIRECT_URI` (§5).
2. If the database already has workspaces, release the claims that earlier disconnects left behind. Run once as `stratosfera_migrator`:

   ```sql
   UPDATE channel_connections
      SET external_account_id = 'released:' || id, encrypted_credentials = NULL, updated_at = now()
    WHERE type IN ('WHATSAPP', 'INSTAGRAM') AND status = 'DISCONNECTED'
      AND external_account_id NOT LIKE 'released:%';
   ```

   Accounts connected manually before this release were never checked for ownership. Review them, and disconnect any that do not belong to the workspace.
3. Deploy the API, then the web app. In between, all visitors share the per-IP login limit of the Vercel addresses, so keep the gap short.
4. Check that it works: fail one login at `https://stratosfera.io/login`, then find `security.login_failed` in the API log. `ipAddress` must be your own public IP, not a Vercel address. Repeat with `curl -X POST https://stratosfera.io/api/v1/AUTH/login -H 'content-type: application/json' -d '{"email":"probe@example.com","password":"wrong-pass-1"}'`: the uppercase path must log the same IP.
5. Calendar connections started before the API deploy fail once with an error. Pressing Connect again works.
6. Rolling back either side is safe. Released channel claims stay released.

**Security log events** (`event` field, no email addresses or tokens):

| `event` | Meaning |
|---|---|
| `security.login_failed` | Failed login. `accountRef` is a keyed hash: many IPs with one `accountRef` point to distributed password guessing |
| `security.refresh_token_reuse` | An old refresh token was replayed; that session was revoked. Possible token theft |
| `security.refresh_grace_exhausted` | More than 5 extra refreshes of one session within 10 s; the session was kept |
| `security.client_ip_signature_invalid` | Rejected client IP header. Occasional: someone probing. Constant: the two `EDGE_PROXY_SECRET` values or clocks differ |

**Log alerts** (IDs only, no customer data):

| `alert` | Meaning | What to do |
|---|---|---|
| `ambiguous_send` | Meta did not confirm an AI or agent reply, reminder, follow-up or review request (timeout, dropped connection, crash). It is never resent, to avoid duplicates | Open the conversation (or the booking, if the log line has a `bookingId`), check on the phone whether the customer got it, and write by hand if not |
| `ai_turn_abandoned` | A turn stayed unfinished after about an hour of retries | Reply by hand; check OpenAI, Meta, email and Redis health. A staff note is in the thread unless the reply was, or may have been, delivered. `alertLost: true` means a handoff email never reached every manager; that always leaves a note |
| `worker_job_final_failure` | A job used up its retries. For `ai-reply-debounce` and `calendar-sync` a sweeper usually still recovers it | Look for `ai_turn_abandoned`, `ambiguous_send` or `calendar_sync_abandoned` for the same conversation or booking |
| `calendar_sync_abandoned` | A booking and its Google event still differ after about 16 hours of retries; the booking shows "sync failed" | Correct the event by hand, or fix the Google connection: reconnecting retries all of them |
| `duplicate_subscription` | Paddle reported a second live subscription for a workspace. The first one stays linked, so the customer may be paying twice | Runbook in §8. Check both in Paddle before canceling anything |
| `billing_payment_unapplied` | A checkout was paid more than 15 minutes ago, but the plan is still not active | Runbook in §8 |
| `redis_memory_high` | Redis is above 70% of `maxmemory`. When it is full, webhooks and background jobs fail. Fires again only after dropping below 60% | Look for a queue that keeps growing (`$COMPOSE logs worker`) and fix its cause. Raise `REDIS_MAXMEMORY` only together with the container's `mem_limit` (at least twice as large) |

These are log lines only. Nothing notifies a person until an external log-alert service is connected.

## 10. Go-live checklist (attach screenshots to the hand-off)

- [ ] Neon: project region **AWS US East 1**; roles `stratosfera_migrator` (BYPASSRLS) and `stratosfera_app` (NOBYPASSRLS). Screenshot of `SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname LIKE 'stratosfera%';`.
- [ ] Hetzner: server location **Ashburn (ash)**; firewall rules (22 restricted, 80/443 open, nothing else).
- [ ] `docker compose … ps`: `api` healthy, `worker` running/healthy, `redis` healthy, `caddy` up.
- [ ] `curl https://api.stratosfera.io/health/ready` → `200` with a valid TLS certificate (browser padlock screenshot).
- [ ] Vercel: Functions region **iad1**; production deployment green; `API_INTERNAL_URL` set.
- [ ] Resend: domain **Verified** (SPF, DKIM, DMARC green); test email received in the feedback mailbox via **Feedback & Ideas**.
- [ ] Meta: webhook **Verified** ✓ with fields subscribed; a test WhatsApp message appears in `/inbox` live.
- [ ] Paddle (sandbox): notification destination active, test checkout → `/billing` shows **Active** for the new plan; Paddle shows delivery `200`.
- [ ] `/billing`: progress bars match `/dashboard` usage; the cancel dialog schedules cancellation at period end.
- [ ] Logs: `docker compose logs api | head` contains JSON with `correlationId` and no tokens, emails or phone numbers.
- [ ] Redis: `docker compose exec redis sh -c 'redis-cli CONFIG GET maxmemory-policy'` → `noeviction`; no host port published (`ss -tlnp | grep 6379` → empty).
