import { createHash } from 'node:crypto';
import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type ApplyTemplateRequest,
  type ApplyTemplateResponse,
  ApplyTemplateResponseSchema,
  INDUSTRY_TEMPLATE_LIST,
  type IndustryTemplateSpec,
  type IndustryTemplateSummary,
  KNOWLEDGE_EMBEDDING_DIMENSIONS,
  type SupportedCurrency,
  TEMPLATE_FAQ_TITLE_SUFFIX,
  type UiLocale,
  buildTemplateInstructions,
  isSupportedCurrency,
  renderTemplateFaqChunks,
  starterPriceMinor,
  templateFaqTitle,
  DEFAULT_AI_LANGUAGES,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { EMBEDDING_TIMEOUT_MS, type EmbeddingProvider } from '../ai/embedding-provider';
import { LlmProviderError } from '../ai/llm-provider';
import type { AuthContext } from '../auth/auth-context';
import { insertChunkRows } from '../knowledge/chunk-writer';
import { writeAudit } from '../shared/audit';
import { ensureAiConfig } from '../shared/dto';

export const DEFAULT_TEMPLATE_LOCALE: UiLocale = 'en';

/** The workspace currency template services are seeded (and previewed) in. */
export async function loadTenantCurrency(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<SupportedCurrency> {
  const { currency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { currency: true },
  });
  if (!isSupportedCurrency(currency)) {
    throw new AppError('VALIDATION_ERROR', 'Workspace currency is not supported');
  }
  return currency;
}

export function toTemplateSummary(
  template: IndustryTemplateSpec,
  locale: UiLocale,
  currency: SupportedCurrency,
): IndustryTemplateSummary {
  return {
    slug: template.slug,
    name: template.name[locale],
    description: template.description[locale],
    personaName: template.aiConfig.personaName,
    servicesCount: template.services.length,
    faqCount: template.faq.length,
    sampleServices: template.services.map((s) => ({
      name: s.name[locale],
      priceMinor: starterPriceMinor(s.priceAmd, currency),
      currency,
      durationMinutes: s.durationMinutes,
    })),
  };
}

export function listTemplateSummaries(
  locale: UiLocale,
  currency: SupportedCurrency,
): IndustryTemplateSummary[] {
  return INDUSTRY_TEMPLATE_LIST.map((t) => toTemplateSummary(t, locale, currency));
}

/** Case/whitespace-insensitive service-name key used for merge dedupe. */
export function serviceNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export interface TemplatesServiceDeps {
  embeddingProvider: EmbeddingProvider;
  logger: Logger;
}

interface PreparedFaq {
  title: string;
  chunks: string[];
  embeddings: number[][];
  contentHash: string;
}

export function createTemplatesService(deps: TemplatesServiceDeps) {
  /** Embeds the FAQ chunks OUTSIDE any DB transaction. */
  async function prepareFaq(template: IndustryTemplateSpec): Promise<PreparedFaq> {
    const chunks = renderTemplateFaqChunks(template);
    let embeddings: number[][];
    try {
      ({ embeddings } = await deps.embeddingProvider.embed(
        chunks,
        AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
      ));
    } catch (err: unknown) {
      if (err instanceof LlmProviderError) {
        throw new AppError(
          'AI_PROVIDER_ERROR',
          'The embedding provider failed while preparing the template. Please retry.',
          { cause: err },
        );
      }
      throw err;
    }
    if (
      embeddings.length !== chunks.length ||
      embeddings.some((e) => e.length !== KNOWLEDGE_EMBEDDING_DIMENSIONS)
    ) {
      throw new AppError('AI_PROVIDER_ERROR', 'The embedding provider returned invalid vectors.');
    }
    return {
      title: templateFaqTitle(template),
      chunks,
      embeddings,
      contentHash: createHash('sha256').update(chunks.join('\n\n')).digest('hex'),
    };
  }

  async function applyServices(
    tx: Prisma.TransactionClient,
    tenantId: string,
    template: IndustryTemplateSpec,
    input: { mode: ApplyTemplateRequest['mode']; locale: UiLocale; currency: SupportedCurrency },
  ): Promise<{ created: number; deactivated: number }> {
    const active = await tx.service.findMany({
      where: { tenantId, isActive: true },
      select: { id: true, name: true },
    });
    let deactivated = 0;
    const existingKeys = new Set<string>();

    if (input.mode === 'replace') {
      const ids = active.map((s) => s.id);
      const referenced = await tx.booking.findMany({
        where: { tenantId, serviceId: { in: ids } },
        select: { serviceId: true },
        distinct: ['serviceId'],
      });
      const referencedIds = referenced
        .map((b) => b.serviceId)
        .filter((id): id is string => id !== null);
      if (referencedIds.length > 0) {
        // Booking history keeps its FK: soft-deactivate instead of deleting.
        const res = await tx.service.updateMany({
          where: { tenantId, id: { in: referencedIds } },
          data: { isActive: false },
        });
        deactivated += res.count;
      }
      const res = await tx.service.deleteMany({
        where: { tenantId, id: { in: ids.filter((id) => !referencedIds.includes(id)) } },
      });
      deactivated += res.count;
    } else {
      for (const s of active) existingKeys.add(serviceNameKey(s.name));
    }

    const toCreate = template.services.filter(
      (s) => !existingKeys.has(serviceNameKey(s.name[input.locale])),
    );
    if (toCreate.length > 0) {
      await tx.service.createMany({
        data: toCreate.map((s) => ({
          tenantId,
          name: s.name[input.locale],
          description: s.description[input.locale],
          durationMinutes: s.durationMinutes,
          priceMinor: starterPriceMinor(s.priceAmd, input.currency),
          currency: input.currency,
          isActive: true,
        })),
      });
    }
    return { created: toCreate.length, deactivated };
  }

  async function applyKnowledge(
    tx: Prisma.TransactionClient,
    tenantId: string,
    faq: PreparedFaq,
    mode: ApplyTemplateRequest['mode'],
  ): Promise<string> {
    const templateSourceWhere = {
      tenantId,
      type: 'FAQ',
      storageKey: null,
    } as const;
    if (mode === 'replace') {
      // Remove FAQ sources seeded by *other* templates; user uploads are untouched.
      await tx.knowledgeSource.deleteMany({
        where: {
          ...templateSourceWhere,
          title: { endsWith: TEMPLATE_FAQ_TITLE_SUFFIX, not: faq.title },
        },
      });
    }
    const existing = await tx.knowledgeSource.findFirst({
      where: { ...templateSourceWhere, title: faq.title },
      select: { id: true },
    });
    const data = {
      status: 'READY',
      contentHash: faq.contentHash,
      errorMessage: null,
    } as const;
    const sourceId =
      existing === null
        ? (
            await tx.knowledgeSource.create({
              data: { tenantId, title: faq.title, type: 'FAQ', storageKey: null, ...data },
              select: { id: true },
            })
          ).id
        : (
            await tx.knowledgeSource.update({
              where: { id: existing.id },
              data,
              select: { id: true },
            })
          ).id;
    await tx.knowledgeChunk.deleteMany({ where: { tenantId, sourceId } });
    await insertChunkRows(tx, {
      tenantId,
      sourceId,
      chunks: faq.chunks,
      embeddings: faq.embeddings,
    });
    return sourceId;
  }

  return {
    async apply(
      auth: AuthContext,
      template: IndustryTemplateSpec,
      input: ApplyTemplateRequest,
      correlationId: string,
    ): Promise<ApplyTemplateResponse> {
      const locale = input.locale ?? DEFAULT_TEMPLATE_LOCALE;
      const faq = await prepareFaq(template);

      const result = await withTenantContext(auth.tenantId, async (tx) => {
        // Serialize concurrent applies per tenant (double clicks, two tabs).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${auth.tenantId}:template-apply`}))`;

        await ensureAiConfig(tx, auth.tenantId);
        const { aiConfig } = template;
        await tx.aiConfig.update({
          where: { tenantId: auth.tenantId },
          data: {
            personaName: aiConfig.personaName,
            toneOfVoice: aiConfig.toneOfVoice,
            systemPromptOverride: buildTemplateInstructions(template, locale),
            fallbackMessage: aiConfig.fallbackMessage[locale],
            businessHours: aiConfig.businessHours,
            supportedLanguages: [...DEFAULT_AI_LANGUAGES],
            // Optional per-template engine settings (e.g. auto service: HOURLY + Vision on).
            ...(aiConfig.bookingMode !== undefined && { bookingMode: aiConfig.bookingMode }),
            ...(aiConfig.visionEnabled !== undefined && { visionEnabled: aiConfig.visionEnabled }),
          },
        });

        const currency = await loadTenantCurrency(tx, auth.tenantId);
        const services = await applyServices(tx, auth.tenantId, template, {
          mode: input.mode,
          locale,
          currency,
        });
        const knowledgeSourceId = await applyKnowledge(tx, auth.tenantId, faq, input.mode);
        const servicesCount = await tx.service.count({
          where: { tenantId: auth.tenantId, isActive: true },
        });

        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'template.applied',
          resourceType: 'industry_template',
          resourceId: knowledgeSourceId,
          metadata: {
            slug: template.slug,
            mode: input.mode,
            locale,
            servicesCreated: services.created,
            servicesDeactivated: services.deactivated,
            chunksCreated: faq.chunks.length,
          },
          correlationId,
        });

        return {
          appliedSlug: template.slug,
          servicesCount,
          servicesCreated: services.created,
          servicesDeactivated: services.deactivated,
          knowledgeSourceId,
          chunksCreated: faq.chunks.length,
        };
      });

      deps.logger.info(
        {
          tenantId: auth.tenantId,
          slug: template.slug,
          mode: input.mode,
          servicesCreated: result.servicesCreated,
          chunksCreated: result.chunksCreated,
          correlationId,
        },
        'industry template applied',
      );
      return ApplyTemplateResponseSchema.parse(result);
    },
  };
}

export type TemplatesService = ReturnType<typeof createTemplatesService>;
