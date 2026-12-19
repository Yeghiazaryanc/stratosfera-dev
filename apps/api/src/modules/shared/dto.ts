import type { AiConfigRow, MessageRow, Prisma, ServiceRow, TenantRow } from '@stratosfera/db';
import {
  type AiConfig,
  AiConfigSchema,
  DEFAULT_BUSINESS_HOURS,
  type MessageDto,
  MessageSchema,
  type ServiceDto,
  ServiceSchema,
  type Workspace,
  WorkspaceSchema,
  DEFAULT_AI_LANGUAGES,
} from '@stratosfera/shared';

/**
 * Row → DTO mappers. DB columns typed as plain strings (currency, tone,
 * languages) are validated against the shared contract here, so a corrupt row
 * surfaces as a logged 500 instead of leaking malformed data to clients.
 */
export function toWorkspaceDto(tenant: TenantRow): Workspace {
  return WorkspaceSchema.parse({
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    timezone: tenant.timezone,
    currency: tenant.currency,
    defaultLanguage: tenant.defaultLanguage,
    status: tenant.status,
    weeklyWinEnabled: tenant.weeklyWinEnabled,
  });
}

export function toAiConfigDto(row: AiConfigRow): AiConfig {
  return AiConfigSchema.parse({
    personaName: row.personaName,
    toneOfVoice: row.toneOfVoice,
    systemPromptOverride: row.systemPromptOverride,
    appliedTemplateKey: row.appliedTemplateKey,
    appliedTemplateLocale: row.appliedTemplateLocale,
    supportedLanguages: row.supportedLanguages,
    businessHours: row.businessHours,
    fallbackMessage: row.fallbackMessage,
    visionEnabled: row.visionEnabled,
    llmModel: row.llmModel,
    temperature: row.temperature,
    maxTokensPerReply: row.maxTokensPerReply,
    monthlyTokenBudget: row.monthlyTokenBudget,
    bookingMode: row.bookingMode,
    bookingBufferMinutes: row.bookingBufferMinutes,
    checkInTime: row.checkInTime,
    checkOutTime: row.checkOutTime,
    businessAddress: row.businessAddress,
    googleMapsUrl: row.googleMapsUrl,
    voiceReplyEnabled: row.voiceReplyEnabled,
    voiceId: row.voiceId,
    smartFollowUpEnabled: row.smartFollowUpEnabled,
    followUpDelayMinutes: row.followUpDelayMinutes,
    reviewBoosterEnabled: row.reviewBoosterEnabled,
    reviewUrl: row.reviewUrl,
    is24x7: row.is24x7,
    depositPaymentUrl: row.depositPaymentUrl,
    bookingWebhookUrl: row.bookingWebhookUrl,
    hasBookingWebhookSecret: row.bookingWebhookSecretEnc !== null,
    messageDebounceSeconds: row.messageDebounceSeconds,
    humanReplyPauseMinutes: row.humanReplyPauseMinutes,
    updatedAt: row.updatedAt.toISOString(),
  });
}

export function toServiceDto(row: ServiceRow): ServiceDto {
  return ServiceSchema.parse({
    id: row.id,
    name: row.name,
    description: row.description,
    durationMinutes: row.durationMinutes,
    priceMinor: row.priceMinor,
    priceStatus: row.priceStatus,
    currency: row.currency,
    category: row.category,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/** Authenticated same-origin path serving a sandbox message's stored media. */
export function sandboxMediaUrl(messageId: string): string {
  return `/api/v1/sandbox/media/${messageId}`;
}

export function toMessageDto(row: MessageRow): MessageDto {
  const media =
    row.mediaStorageKey === null || row.mediaMimeType === null
      ? null
      : {
          kind: row.mediaMimeType.startsWith('image/') ? 'IMAGE' : 'AUDIO',
          mimeType: row.mediaMimeType,
          transcript: row.mediaTranscript,
          url: sandboxMediaUrl(row.id),
        };
  return MessageSchema.parse({
    id: row.id,
    conversationId: row.conversationId,
    senderType: row.senderType,
    contentType: row.contentType,
    body: row.body,
    isAfterHours: row.isAfterHours,
    correlationId: row.correlationId,
    createdAt: row.createdAt.toISOString(),
    media,
    isVoiceReply: row.isVoiceReply,
  });
}

/** Default AI configuration for a new workspace. */
export function defaultAiConfigData(tenantId: string): Prisma.AiConfigUncheckedCreateInput {
  return {
    tenantId,
    supportedLanguages: [...DEFAULT_AI_LANGUAGES],
    visionEnabled: false,
    businessHours: DEFAULT_BUSINESS_HOURS,
  };
}

/** Loads the tenant's AI config, creating the default row if it is missing. */
export async function ensureAiConfig(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<AiConfigRow> {
  return tx.aiConfig.upsert({
    where: { tenantId },
    create: defaultAiConfigData(tenantId),
    update: {},
  });
}
