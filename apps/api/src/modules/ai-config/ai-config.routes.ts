import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  type AiConfigResponse,
  AppError,
  MANAGER_ROLES,
  UpdateAiConfigRequestSchema,
  type WebhookTestResponse,
  WebhookTestResponseSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { Logger } from '../../lib/logger';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import type { TokenCipher } from '../../lib/token-crypto';
import { requireRole } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { UrlImportError, assertSafeUrl } from '../knowledge/url-fetcher';
import { changedKeys, writeAudit } from '../shared/audit';
import { ensureAiConfig, toAiConfigDto } from '../shared/dto';
import { monthTokensUsed } from '../shared/usage';
import { type WebhookDeliverer, WebhookDeliveryError } from '../webhooks/outbound-webhook-delivery';
import { buildBookingWebhookBody } from '../webhooks/outbound-webhook-queue';
import { loadWebhookTarget } from '../webhooks/outbound-webhook-worker';

export interface AiConfigRouterDeps {
  authenticate: RequestHandler;
  now: () => Date;
  /** AES-256-GCM cipher for the webhook signing secret at rest. */
  tokenCipher: TokenCipher;
  /** SSRF-safe POST used by the synchronous "Send test webhook". */
  deliverWebhook: WebhookDeliverer;
  rateLimiter: RateLimiter;
  webhookTestRateLimit: RateLimitRule;
  logger: Logger;
}

/**
 * Pure URL rules only (protocol, credentials, ports, localhost / internal
 * names, private IP literals). DNS is re-checked at delivery and connect time.
 */
function assertSafeWebhookUrl(url: string): void {
  try {
    assertSafeUrl(url);
  } catch (err: unknown) {
    if (!(err instanceof UrlImportError)) throw err;
    throw new AppError('VALIDATION_ERROR', 'Webhook URL is not allowed', {
      fieldErrors: {
        bookingWebhookUrl: [
          'Use a public https:// address (no localhost, private IPs or custom ports)',
        ],
      },
      cause: err,
    });
  }
}

export function createAiConfigRouter(deps: AiConfigRouterDeps): Router {
  const { authenticate, now, tokenCipher } = deps;
  const router = Router();
  router.use(authenticate);

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const body = await withTenantContext(tenantId, async (tx): Promise<AiConfigResponse> => ({
      config: toAiConfigDto(await ensureAiConfig(tx, tenantId)),
      usage: { monthTokensUsed: await monthTokensUsed(tx, tenantId, now()) },
    }));
    res.json(body);
  });

  router.patch('/', requireRole(...MANAGER_ROLES), async (req, res) => {
    const auth = getAuth(req);
    const p = UpdateAiConfigRequestSchema.parse(req.body);
    if (p.bookingWebhookUrl !== undefined && p.bookingWebhookUrl !== null) {
      assertSafeWebhookUrl(p.bookingWebhookUrl);
    }
    // Encrypt before opening the TX; the plaintext never reaches the DB or logs.
    const secretEnc =
      p.bookingWebhookSecret === undefined
        ? undefined
        : p.bookingWebhookSecret === null
          ? null
          : tokenCipher.encrypt(p.bookingWebhookSecret);
    const body = await withTenantContext(auth.tenantId, async (tx): Promise<AiConfigResponse> => {
      await ensureAiConfig(tx, auth.tenantId);
      const row = await tx.aiConfig.update({
        where: { tenantId: auth.tenantId },
        data: {
          ...(p.personaName !== undefined && { personaName: p.personaName }),
          ...(p.toneOfVoice !== undefined && { toneOfVoice: p.toneOfVoice }),
          ...(p.systemPromptOverride !== undefined && {
            systemPromptOverride: p.systemPromptOverride === '' ? null : p.systemPromptOverride,
          }),
          ...(p.supportedLanguages !== undefined && { supportedLanguages: p.supportedLanguages }),
          ...(p.businessHours !== undefined && { businessHours: p.businessHours }),
          ...(p.fallbackMessage !== undefined && {
            fallbackMessage: p.fallbackMessage === '' ? null : p.fallbackMessage,
          }),
          ...(p.visionEnabled !== undefined && { visionEnabled: p.visionEnabled }),
          ...(p.llmModel !== undefined && { llmModel: p.llmModel }),
          ...(p.temperature !== undefined && { temperature: p.temperature }),
          ...(p.maxTokensPerReply !== undefined && { maxTokensPerReply: p.maxTokensPerReply }),
          ...(p.monthlyTokenBudget !== undefined && { monthlyTokenBudget: p.monthlyTokenBudget }),
          ...(p.bookingMode !== undefined && { bookingMode: p.bookingMode }),
          ...(p.bookingBufferMinutes !== undefined && {
            bookingBufferMinutes: p.bookingBufferMinutes,
          }),
          ...(p.checkInTime !== undefined && { checkInTime: p.checkInTime }),
          ...(p.checkOutTime !== undefined && { checkOutTime: p.checkOutTime }),
          ...(p.businessAddress !== undefined && {
            businessAddress: p.businessAddress === '' ? null : p.businessAddress,
          }),
          ...(p.googleMapsUrl !== undefined && { googleMapsUrl: p.googleMapsUrl }),
          ...(p.voiceReplyEnabled !== undefined && { voiceReplyEnabled: p.voiceReplyEnabled }),
          ...(p.voiceId !== undefined && { voiceId: p.voiceId }),
          ...(p.smartFollowUpEnabled !== undefined && {
            smartFollowUpEnabled: p.smartFollowUpEnabled,
          }),
          ...(p.followUpDelayMinutes !== undefined && {
            followUpDelayMinutes: p.followUpDelayMinutes,
          }),
          ...(p.reviewBoosterEnabled !== undefined && {
            reviewBoosterEnabled: p.reviewBoosterEnabled,
          }),
          ...(p.reviewUrl !== undefined && { reviewUrl: p.reviewUrl }),
          ...(p.is24x7 !== undefined && { is24x7: p.is24x7 }),
          ...(p.depositPaymentUrl !== undefined && { depositPaymentUrl: p.depositPaymentUrl }),
          ...(p.bookingWebhookUrl !== undefined && { bookingWebhookUrl: p.bookingWebhookUrl }),
          ...(secretEnc !== undefined && { bookingWebhookSecretEnc: secretEnc }),
          ...(p.messageDebounceSeconds !== undefined && {
            messageDebounceSeconds: p.messageDebounceSeconds,
          }),
          ...(p.humanReplyPauseMinutes !== undefined && {
            humanReplyPauseMinutes: p.humanReplyPauseMinutes,
          }),
        },
      });
      await writeAudit(tx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'ai_config.updated',
        resourceType: 'ai_config',
        resourceId: row.id,
        metadata: { changed: changedKeys(p) },
        correlationId: req.correlationId,
      });
      return {
        config: toAiConfigDto(row),
        usage: { monthTokensUsed: await monthTokensUsed(tx, auth.tenantId, now()) },
      };
    });
    res.json(body);
  });

  /**
   * Synchronous `webhook.test` ping through the same SSRF-safe deliverer the
   * worker uses (strictly outside any TX), so the UI shows the real outcome.
   * Rate-limited per tenant: it opens outbound sockets on demand.
   */
  router.post(
    '/webhook-test',
    requireRole(...MANAGER_ROLES),
    rateLimit({
      limiter: deps.rateLimiter,
      name: 'webhook-test',
      rule: deps.webhookTestRateLimit,
      key: (req) => getAuth(req).tenantId,
    }),
    async (req, res) => {
      const auth = getAuth(req);
      const target = await loadWebhookTarget(auth.tenantId, tokenCipher);
      if (target === null) {
        throw new AppError('VALIDATION_ERROR', 'Save a webhook URL first', {
          fieldErrors: { bookingWebhookUrl: ['Save a webhook URL first'] },
        });
      }
      const deliveryId = randomUUID();
      let result: WebhookTestResponse;
      try {
        const { statusCode } = await deps.deliverWebhook({
          url: target.url,
          secret: target.secret,
          event: 'webhook.test',
          deliveryId,
          body: buildBookingWebhookBody('webhook.test', deliveryId, now()),
        });
        result = { ok: true, deliveryId, statusCode, errorCode: null };
      } catch (err: unknown) {
        if (!(err instanceof WebhookDeliveryError)) throw err;
        result = { ok: false, deliveryId, statusCode: err.statusCode, errorCode: err.code };
      }
      await withTenantContext(auth.tenantId, (tx) =>
        writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: result.ok ? 'webhook.delivered' : 'webhook.failed',
          resourceType: 'ai_config',
          metadata: {
            event: 'webhook.test',
            deliveryId,
            statusCode: result.statusCode,
            attempt: 1,
            ...(result.errorCode !== null && { errorCode: result.errorCode }),
          },
          correlationId: req.correlationId,
        }),
      );
      deps.logger.info(
        {
          tenantId: auth.tenantId,
          deliveryId,
          event: 'webhook.test',
          ok: result.ok,
          statusCode: result.statusCode,
          errorCode: result.errorCode,
          correlationId: req.correlationId,
        },
        'webhook test delivered',
      );
      res.json(WebhookTestResponseSchema.parse(result));
    },
  );

  return router;
}
