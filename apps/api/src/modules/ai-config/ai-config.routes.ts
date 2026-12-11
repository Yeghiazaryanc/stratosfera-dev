import { withTenantContext } from '@stratosfera/db';
import {
  type AiConfigResponse,
  MANAGER_ROLES,
  UpdateAiConfigRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { changedKeys, writeAudit } from '../shared/audit';
import { ensureAiConfig, toAiConfigDto } from '../shared/dto';
import { monthTokensUsed } from '../shared/usage';

export function createAiConfigRouter(authenticate: RequestHandler, now: () => Date): Router {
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

  return router;
}
