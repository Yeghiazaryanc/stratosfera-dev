import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, Router } from 'express';
import { createBookingDomain } from './composition';
import type { FileParser } from './lib/file-parsing/parser-process';
import { createKeyedGate } from './lib/keyed-gate';
import type { Logger } from './lib/logger';
import { DEFAULT_RATE_LIMITS, type RateLimitConfig, type RateLimiter } from './lib/rate-limiter';
import { requireAuth } from './middleware/auth';
import { clientIpMiddleware } from './middleware/client-ip';
import { correlationIdMiddleware } from './middleware/correlation-id';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requestLoggerMiddleware } from './middleware/request-logger';
import { tenantSlot } from './middleware/tenant-slot';
import { createAiConfigRouter } from './modules/ai-config/ai-config.routes';
import { createDashboardRouter } from './modules/dashboard/dashboard.routes';
import type { ObjectStorage } from './lib/storage/object-storage';
import type { EmbeddingProvider } from './modules/ai/embedding-provider';
import type { LlmProvider } from './modules/ai/llm-provider';
import type { MediaPreprocessor } from './modules/ai/media-preprocessor';
import type { MediaProvider } from './modules/ai/media-provider';
import { resyncAfterReconnect } from './modules/bookings/calendar-resync';
import type { CalendarSyncScheduler } from './modules/bookings/calendar-sync-queue';
import type { EngagementScheduler } from './modules/engagement/engagement-queue';
import { createOnboardingRouter } from './modules/onboarding/onboarding.routes';
import { createOnboardingService } from './modules/onboarding/onboarding.service';
import { createAuthRouter } from './modules/auth/auth.routes';
import type { PasswordResetQueue } from './modules/auth/password-reset-queue';
import { createPasswordResetService } from './modules/auth/password-reset.service';
import { createAuthService } from './modules/auth/auth.service';
import type { IndexingQueue } from './modules/knowledge/indexing-queue';
import { createKnowledgeRouter } from './modules/knowledge/knowledge.routes';
import { createKnowledgeService } from './modules/knowledge/knowledge.service';
import type { UrlFetcher } from './modules/knowledge/url-fetcher';
import { createSandboxRouter } from './modules/sandbox/sandbox.routes';
import { createSandboxService } from './modules/sandbox/sandbox.service';
import { createServicesRouter } from './modules/services/services.routes';
import { createTemplatesRouter } from './modules/templates/templates.routes';
import { createTemplatesService } from './modules/templates/templates.service';
import { createWorkspaceRouter } from './modules/workspace/workspace.routes';
import type { TokenCipher } from './lib/token-crypto';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import type { ReminderScheduler } from './modules/bookings/reminder-queue';
import { createBookingResourcesRouter } from './modules/bookings/resources.routes';
import type { CalendarProvider } from './modules/calendar/calendar-provider';
import { createCalendarRouter } from './modules/calendar/calendar.routes';
import {
  type OAuthStateStore,
  createOAuthStateSigner,
  deriveOAuthStateKey,
} from './modules/calendar/oauth-state';
import { createHealthRouter, type HealthChecks } from './routes/health';
import { createWaitlistRouter } from './modules/bookings/waitlist.routes';
import type { EmailProvider } from './modules/notifications/email-provider';
import type { WebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import type { OutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';
import { createChannelsRouter } from './modules/channels/channels.routes';
import { createChannelsService } from './modules/channels/channels.service';
import type { InboxEventPublisher } from './modules/inbox/inbox-events';
import { createInboxRouter } from './modules/inbox/inbox.routes';
import type { AiResumeScheduler } from './modules/inbox/ai-resume-queue';
import { createInboxService } from './modules/inbox/inbox.service';
import type { SseBroker } from './modules/inbox/sse-broker';
import type { MetaInboundQueue } from './modules/meta/meta-inbound-queue';
import type { MetaProvider } from './modules/meta/meta-provider';
import type { MetaWebhookSecrets } from './modules/meta/meta-signature';
import { createMetaWebhookIngestor } from './modules/meta/meta-webhook';
import { createMetaWebhookRouter } from './modules/meta/meta-webhook.routes';
import type { TrustProxySetting } from './config/env';
import { createBillingRouter } from './modules/billing/billing.routes';
import { createBillingService } from './modules/billing/billing.service';
import type { BillingRuntime } from './modules/billing/factory';
import { MockBillingProvider } from './modules/billing/mock-billing-provider';
import { createPaddleWebhookIngestor } from './modules/billing/paddle-webhook';
import { createPaddleWebhookRouter } from './modules/billing/paddle-webhook.routes';
import { createTenantLinkSigner, deriveTenantLinkKey } from './modules/billing/tenant-link';
import { createFeedbackRouter } from './modules/feedback/feedback.routes';
import { createFeedbackService } from './modules/feedback/feedback.service';

export interface AppDeps {
  logger: Logger;
  checks: HealthChecks;
  readinessTimeoutMs?: number;
  /** Exact browser origin allowed by CORS (credentials enabled). */
  webOrigin: string;
  /** HS256 key for access tokens (≥ 32 bytes). */
  accessSecret: Uint8Array;
  /** `Secure` cookie flag — true in production. */
  secureCookies: boolean;
  rateLimiter: RateLimiter;
  rateLimits?: Partial<RateLimitConfig>;
  llmProvider: LlmProvider;
  mediaPreprocessor: MediaPreprocessor;
  /** Vision / STT / TTS (OpenAI or deterministic mock). */
  mediaProvider: MediaProvider;
  embeddingProvider: EmbeddingProvider;
  objectStorage: ObjectStorage;
  indexingQueue: IndexingQueue;
  /** SSRF-hardened fetcher for the website import. */
  urlFetcher: UrlFetcher;
  /** Parses uploaded files and fetched pages in a separate, limited process. */
  fileParser: FileParser;
  calendarProvider: CalendarProvider;
  /** AES-256-GCM cipher for OAuth tokens at rest. */
  tokenCipher: TokenCipher;
  oauthStateStore: OAuthStateStore;
  reminderScheduler: ReminderScheduler;
  calendarSyncScheduler?: CalendarSyncScheduler;
  /** Timed AI pause auto-resume producer (absent → lazy inbound fallback only). */
  aiResumeScheduler?: AiResumeScheduler;
  /** Smart Follow-Up + Review Booster producer. */
  engagementScheduler: EngagementScheduler;
  /** Outbound booking webhooks producer (Zapier / Make). */
  outboundWebhookScheduler: OutboundWebhookScheduler;
  /** SSRF-safe single POST (used synchronously by "Send test webhook"). */
  webhookDeliverer: WebhookDeliverer;
  /** Transactional email (waitlist manager alerts). */
  emailProvider: EmailProvider;
  /** Forgot-password producer: token + email are issued by the worker. */
  passwordResetQueue: PasswordResetQueue;
  /** WhatsApp Cloud API / Instagram Messaging (Graph or deterministic mock). */
  metaProvider: MetaProvider;
  /** App secret (HMAC) + verify token; HKDF-derived in mock mode. */
  metaWebhookSecrets: MetaWebhookSecrets;
  metaInboundQueue: MetaInboundQueue;
  /** Embedded Signup popup config (`null` → manual / mock connect only). */
  metaEmbeddedSignup: { appId: string; configId: string; graphApiVersion: string } | null;
  inboxPublisher: InboxEventPublisher;
  sseBroker: SseBroker;
  /** Paddle Billing v2 (or the signed mock) — see `createBillingRuntime`. */
  billing: BillingRuntime;
  /** `FEEDBACK_TO_EMAIL`; `null` → fallback product inbox (dev / mock). */
  feedbackToEmail: string | null;
  /** Express `trust proxy` (default `loopback`: the local Next.js rewrite proxy). */
  trustProxy?: TrustProxySetting;
  /** `EDGE_PROXY_SECRET`: verifies the client IP signed by the web tier. */
  edgeProxySecret?: string;
  now?: () => Date;
}

/** Website and services imports one workspace may run at once. */
const IMPORTS_PER_TENANT = 2;

/** Express app factory: no I/O, no listen — fully testable with injected deps. */
export function createApp(deps: AppDeps): Express {
  const { logger, checks, readinessTimeoutMs } = deps;
  const now = deps.now ?? (() => new Date());
  const rateLimits: RateLimitConfig = { ...DEFAULT_RATE_LIMITS, ...deps.rateLimits };
  const app = express();

  app.disable('x-powered-by');
  // Local dev: the Next.js rewrite proxy on loopback. Production: the Caddy hop(s).
  app.set('trust proxy', deps.trustProxy ?? 'loopback');

  app.use(correlationIdMiddleware);
  app.use(requestLoggerMiddleware(logger));
  app.use(
    cors({
      origin: deps.webOrigin,
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['content-type', 'x-correlation-id'],
      exposedHeaders: ['x-correlation-id', 'retry-after'],
    }),
  );
  app.use(cookieParser());

  // Meta webhooks parse their own raw body: HMAC must see the exact signed bytes,
  // so this router is mounted BEFORE the global JSON parser.
  const metaIngestor = createMetaWebhookIngestor({
    appSecret: deps.metaWebhookSecrets.appSecret,
    queue: deps.metaInboundQueue,
    logger,
  });
  app.use(
    '/api/v1/webhooks/meta',
    createMetaWebhookRouter({
      verifyToken: deps.metaWebhookSecrets.verifyToken,
      ingestor: metaIngestor,
      logger,
    }),
  );

  // Paddle Billing v2 notifications: same raw-body rule as Meta.
  const paddleIngestor = createPaddleWebhookIngestor({
    webhookSecret: deps.billing.webhookSecret,
    prices: deps.billing.prices,
    tenantLink: createTenantLinkSigner(deriveTenantLinkKey(deps.accessSecret)),
    logger,
    now,
  });
  app.use(
    '/api/v1/webhooks/paddle',
    createPaddleWebhookRouter({ ingestor: paddleIngestor, logger }),
  );

  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/health',
    createHealthRouter({
      checks,
      ...(readinessTimeoutMs !== undefined && { timeoutMs: readinessTimeoutMs }),
      onCheckFailure: ({ component, error }, correlationId) => {
        logger.warn({ component, err: error, correlationId }, 'readiness check failed');
      },
    }),
  );

  const authenticate = requireAuth({ accessSecret: deps.accessSecret, now });
  const authService = createAuthService({ accessSecret: deps.accessSecret, now, logger });
  const knowledgeService = createKnowledgeService({
    storage: deps.objectStorage,
    embeddingProvider: deps.embeddingProvider,
    indexingQueue: deps.indexingQueue,
    urlFetcher: deps.urlFetcher,
    fileParser: deps.fileParser,
    logger,
  });

  const { calendarService, availabilityService, bookingService, waitlistService } =
    createBookingDomain({
      calendarProvider: deps.calendarProvider,
      cipher: deps.tokenCipher,
      reminders: deps.reminderScheduler,
      ...(deps.calendarSyncScheduler !== undefined && {
        calendarSync: deps.calendarSyncScheduler,
      }),
      engagement: deps.engagementScheduler,
      outboundWebhooks: deps.outboundWebhookScheduler,
      emailProvider: deps.emailProvider,
      webOrigin: deps.webOrigin,
      logger,
      now,
    });

  const sandboxService = createSandboxService({
    llmProvider: deps.llmProvider,
    mediaPreprocessor: deps.mediaPreprocessor,
    mediaProvider: deps.mediaProvider,
    storage: deps.objectStorage,
    engagement: deps.engagementScheduler,
    embeddingProvider: deps.embeddingProvider,
    bookingService,
    availabilityService,
    waitlistService,
    logger,
    now,
  });

  const channelsService = createChannelsService({
    metaProvider: deps.metaProvider,
    cipher: deps.tokenCipher,
    calendarService,
    publisher: deps.inboxPublisher,
    ingestor: metaIngestor,
    webhookSecret: deps.metaWebhookSecrets.appSecret,
    embeddedSignup: deps.metaEmbeddedSignup,
    logger,
    now,
  });
  const inboxService = createInboxService({
    metaProvider: deps.metaProvider,
    cipher: deps.tokenCipher,
    storage: deps.objectStorage,
    engagement: deps.engagementScheduler,
    publisher: deps.inboxPublisher,
    ...(deps.aiResumeScheduler !== undefined && { aiResume: deps.aiResumeScheduler }),
    logger,
    now,
  });

  const billingService = createBillingService({
    provider:
      deps.billing.paddleProvider ??
      new MockBillingProvider({
        webhookSecret: deps.billing.webhookSecret,
        deliver: (raw, signature, correlationId) =>
          paddleIngestor.ingest(raw, signature, correlationId),
        now,
      }),
    prices: deps.billing.prices,
    paddleClientConfig: deps.billing.paddleClientConfig,
    tenantLink: createTenantLinkSigner(deriveTenantLinkKey(deps.accessSecret)),
    logger,
    now,
  });

  const templatesService = createTemplatesService({
    embeddingProvider: deps.embeddingProvider,
    logger,
  });

  const v1 = Router();
  v1.use(
    '/auth',
    createAuthRouter({
      authService,
      accessSecret: deps.accessSecret,
      secureCookies: deps.secureCookies,
      now,
      clientIp: clientIpMiddleware({ secret: deps.edgeProxySecret ?? null, now, logger }),
      rateLimiter: deps.rateLimiter,
      rateLimits,
      passwordReset: {
        service: createPasswordResetService({
          emailProvider: deps.emailProvider,
          webOrigin: deps.webOrigin,
          logger,
          now,
        }),
        queue: deps.passwordResetQueue,
      },
    }),
  );
  v1.use('/workspace', createWorkspaceRouter(authenticate));
  v1.use(
    '/ai-config',
    createAiConfigRouter({
      authenticate,
      now,
      tokenCipher: deps.tokenCipher,
      deliverWebhook: deps.webhookDeliverer,
      rateLimiter: deps.rateLimiter,
      webhookTestRateLimit: rateLimits.webhookTest,
      logger,
    }),
  );
  // One cap for both imports: they share the parser's 5 places.
  const importSlot = tenantSlot(createKeyedGate({ perKey: IMPORTS_PER_TENANT }));
  v1.use(
    '/services',
    createServicesRouter({
      authenticate,
      rateLimiter: deps.rateLimiter,
      importRateLimit: rateLimits.servicesImport,
      importSlot,
      fileParser: deps.fileParser,
    }),
  );
  v1.use(
    '/sandbox',
    createSandboxRouter({
      authenticate,
      sandboxService,
      rateLimiter: deps.rateLimiter,
      messageRateLimit: rateLimits.sandboxMessages,
      mediaRateLimit: rateLimits.sandboxMedia,
      dayRateLimit: { trial: rateLimits.sandboxDayTrial, paid: rateLimits.sandboxDayPaid },
    }),
  );
  v1.use(
    '/knowledge',
    createKnowledgeRouter({
      authenticate,
      knowledgeService,
      storage: deps.objectStorage,
      rateLimiter: deps.rateLimiter,
      searchRateLimit: rateLimits.knowledgeSearch,
      urlImportRateLimit: rateLimits.knowledgeUrlImport,
      indexRateLimit: rateLimits.knowledgeIndex,
      indexDayRateLimit: rateLimits.knowledgeIndexDay,
      editRateLimit: rateLimits.knowledgeEdit,
      editDayRateLimit: rateLimits.knowledgeEditDay,
      importSlot,
      logger,
    }),
  );
  v1.use('/dashboard', createDashboardRouter(authenticate, now));
  v1.use(
    '/onboarding',
    createOnboardingRouter({
      authenticate,
      onboardingService: createOnboardingService({
        storage: deps.objectStorage,
        mediaProvider: deps.mediaProvider,
        logger,
        now,
      }),
    }),
  );
  v1.use(
    '/templates',
    createTemplatesRouter({
      authenticate,
      templatesService,
      rateLimiter: deps.rateLimiter,
      applyRateLimit: rateLimits.templateApply,
    }),
  );
  v1.use('/booking-resources', createBookingResourcesRouter(authenticate));
  v1.use('/bookings', createBookingsRouter({ authenticate, bookingService, availabilityService }));
  v1.use('/waitlist', createWaitlistRouter({ authenticate, waitlistService }));
  v1.use(
    '/integrations/google',
    createCalendarRouter({
      authenticate,
      provider: deps.calendarProvider,
      connectionService: calendarService,
      stateSigner: createOAuthStateSigner(deriveOAuthStateKey(deps.accessSecret)),
      stateStore: deps.oauthStateStore,
      secureCookies: deps.secureCookies,
      webOrigin: deps.webOrigin,
      logger,
      ...(deps.calendarSyncScheduler !== undefined && {
        onReconnected: async (tenantId: string, correlationId: string) => {
          if (deps.calendarSyncScheduler === undefined) return;
          await resyncAfterReconnect(
            { calendarSync: deps.calendarSyncScheduler, logger, now },
            tenantId,
            correlationId,
          );
        },
      }),
    }),
  );
  v1.use(
    '/channels',
    createChannelsRouter({
      authenticate,
      channelsService,
      metaMode: deps.metaProvider.mode,
      rateLimiter: deps.rateLimiter,
      simulateRateLimit: rateLimits.metaSimulate,
    }),
  );
  v1.use(
    '/inbox',
    createInboxRouter({
      authenticate,
      inboxService,
      sseBroker: deps.sseBroker,
      rateLimiter: deps.rateLimiter,
      sendRateLimit: rateLimits.inboxSend,
    }),
  );
  v1.use(
    '/billing',
    createBillingRouter({
      authenticate,
      billingService,
      rateLimiter: deps.rateLimiter,
      checkoutRateLimit: rateLimits.billingCheckout,
    }),
  );
  v1.use(
    '/feedback',
    createFeedbackRouter({
      authenticate,
      feedbackService: createFeedbackService({
        emailProvider: deps.emailProvider,
        toEmail: deps.feedbackToEmail,
        logger,
      }),
      rateLimiter: deps.rateLimiter,
      feedbackRateLimit: rateLimits.feedback,
    }),
  );
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
