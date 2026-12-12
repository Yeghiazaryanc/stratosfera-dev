import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, Router } from 'express';
import type { Logger } from './lib/logger';
import { DEFAULT_RATE_LIMITS, type RateLimitConfig, type RateLimiter } from './lib/rate-limiter';
import { requireAuth } from './middleware/auth';
import { correlationIdMiddleware } from './middleware/correlation-id';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requestLoggerMiddleware } from './middleware/request-logger';
import { createAiConfigRouter } from './modules/ai-config/ai-config.routes';
import { createDashboardRouter } from './modules/dashboard/dashboard.routes';
import type { ObjectStorage } from './lib/storage/object-storage';
import type { EmbeddingProvider } from './modules/ai/embedding-provider';
import type { LlmProvider } from './modules/ai/llm-provider';
import type { MediaPreprocessor } from './modules/ai/media-preprocessor';
import type { MediaProvider } from './modules/ai/media-provider';
import type { EngagementScheduler } from './modules/engagement/engagement-queue';
import { createOnboardingRouter } from './modules/onboarding/onboarding.routes';
import { createOnboardingService } from './modules/onboarding/onboarding.service';
import { createAuthRouter } from './modules/auth/auth.routes';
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
import { createAvailabilityService } from './modules/bookings/availability.service';
import { createBookingService } from './modules/bookings/booking.service';
import { createBookingsRouter } from './modules/bookings/bookings.routes';
import type { ReminderScheduler } from './modules/bookings/reminder-queue';
import { createBookingResourcesRouter } from './modules/bookings/resources.routes';
import { createCalendarConnectionService } from './modules/calendar/calendar-connection.service';
import type { CalendarProvider } from './modules/calendar/calendar-provider';
import { createCalendarRouter } from './modules/calendar/calendar.routes';
import {
  type OAuthStateStore,
  createOAuthStateSigner,
  deriveOAuthStateKey,
} from './modules/calendar/oauth-state';
import { createHealthRouter, type HealthChecks } from './routes/health';
import { createWaitlistRouter } from './modules/bookings/waitlist.routes';
import { createWaitlistService } from './modules/bookings/waitlist.service';
import type { EmailProvider } from './modules/notifications/email-provider';
import type { WebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import type { OutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';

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
  calendarProvider: CalendarProvider;
  /** AES-256-GCM cipher for OAuth tokens at rest. */
  tokenCipher: TokenCipher;
  oauthStateStore: OAuthStateStore;
  reminderScheduler: ReminderScheduler;
  /** Smart Follow-Up + Review Booster producer. */
  engagementScheduler: EngagementScheduler;
  /** Outbound booking webhooks producer (Zapier / Make). */
  outboundWebhookScheduler: OutboundWebhookScheduler;
  /** SSRF-safe single POST (used synchronously by "Send test webhook"). */
  webhookDeliverer: WebhookDeliverer;
  /** Transactional email (waitlist manager alerts). */
  emailProvider: EmailProvider;
  now?: () => Date;
}

/** Express app factory: no I/O, no listen — fully testable with injected deps. */
export function createApp(deps: AppDeps): Express {
  const { logger, checks, readinessTimeoutMs } = deps;
  const now = deps.now ?? (() => new Date());
  const rateLimits: RateLimitConfig = { ...DEFAULT_RATE_LIMITS, ...deps.rateLimits };
  const app = express();

  app.disable('x-powered-by');
  // The Next.js rewrite proxy runs on loopback; trust its X-Forwarded-For only.
  app.set('trust proxy', 'loopback');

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
    logger,
  });

  const calendarService = createCalendarConnectionService({
    provider: deps.calendarProvider,
    cipher: deps.tokenCipher,
    logger,
    now,
  });
  const availabilityService = createAvailabilityService({ calendarService, logger, now });
  const bookingService = createBookingService({
    calendarService,
    calendarProvider: deps.calendarProvider,
    reminders: deps.reminderScheduler,
    engagement: deps.engagementScheduler,
    outboundWebhooks: deps.outboundWebhookScheduler,
    logger,
    now,
  });
  const waitlistService = createWaitlistService({
    emailProvider: deps.emailProvider,
    webOrigin: deps.webOrigin,
    logger,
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
      rateLimiter: deps.rateLimiter,
      authRateLimit: rateLimits.auth,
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
  v1.use(
    '/services',
    createServicesRouter({
      authenticate,
      rateLimiter: deps.rateLimiter,
      importRateLimit: rateLimits.servicesImport,
    }),
  );
  v1.use(
    '/sandbox',
    createSandboxRouter({
      authenticate,
      sandboxService,
      rateLimiter: deps.rateLimiter,
      messageRateLimit: rateLimits.sandboxMessages,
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
  v1.use('/templates', createTemplatesRouter({ authenticate, templatesService }));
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
      webOrigin: deps.webOrigin,
      logger,
    }),
  );
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
