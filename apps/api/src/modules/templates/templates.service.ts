import { createHash } from 'node:crypto';
import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type ApplyTemplateRequest,
  type ApplyTemplateResponse,
  ApplyTemplateResponseSchema,
  CATEGORY_LIST,
  type CatalogLocale,
  CatalogLocaleSchema,
  DEFAULT_AI_LANGUAGES,
  type IndustryKey,
  IndustryKeySchema,
  KNOWLEDGE_EMBEDDING_DIMENSIONS,
  type SubTemplate,
  type SubTemplateSummary,
  type SupportedCurrency,
  type TemplateCatalogResponse,
  TemplateCatalogResponseSchema,
  buildIndustryInstructions,
  getSubTemplate,
  isSupportedCurrency,
  quotablePriceMinor,
  sanitizeKnowledgeDocument,
  starterServicePrice,
  templateKbTitle,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { EMBEDDING_TIMEOUT_MS, type EmbeddingProvider } from '../ai/embedding-provider';
import { LlmProviderError } from '../ai/llm-provider';
import type { AuthContext } from '../auth/auth-context';
import { insertChunkRows } from '../knowledge/chunk-writer';
import { chunkText } from '../knowledge/chunker';
import { writeAudit } from '../shared/audit';
import { ensureAiConfig } from '../shared/dto';

type Tx = Prisma.TransactionClient;

/** Title suffix of the pre-catalog (v1) trilingual FAQ sources, removed on apply. */
const LEGACY_FAQ_TITLE_SUFFIX = ' — Starter FAQ';

export interface TenantTemplateContext {
  currency: SupportedCurrency;
  /** Content language used when the request does not name one. */
  defaultLocale: CatalogLocale;
}

/** Workspace currency (services are seeded / previewed in it) + default content language. */
export async function loadTenantTemplateContext(
  tx: Tx,
  tenantId: string,
): Promise<TenantTemplateContext> {
  const { currency, defaultLanguage } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { currency: true, defaultLanguage: true },
  });
  if (!isSupportedCurrency(currency)) {
    throw new AppError('VALIDATION_ERROR', 'Workspace currency is not supported');
  }
  return { currency, defaultLocale: defaultLanguage === 'hy' ? 'hy' : 'en' };
}

/** One sub-template, in ONE language, as shown by the picker. */
export function toSubTemplateSummary(
  sub: SubTemplate,
  locale: CatalogLocale,
  currency: SupportedCurrency,
): SubTemplateSummary {
  const content = sub.locales[locale];
  const rendered = sanitizeKnowledgeDocument(content.kb);
  return {
    key: sub.key,
    name: content.name,
    description: content.description,
    personaName: content.personaName,
    greeting: content.greeting,
    bookingMode: sub.bookingMode ?? null,
    services: content.services.map((s) => {
      const { priceMinor, priceStatus } = starterServicePrice(s.price, currency);
      return {
        name: s.name,
        description: s.description ?? null,
        durationMinutes: s.durationMinutes,
        priceStatus,
        priceMinor: quotablePriceMinor(priceMinor, priceStatus),
        currency,
      };
    }),
    kbVisibleLines: rendered.counts.visible + rendered.counts.freeStripped,
    kbHiddenLines: rendered.hiddenCount,
    promoCount: content.kb.sections.flatMap((s) => s.lines).filter((l) => l.kind === 'promo')
      .length,
  };
}

export function buildTemplateCatalog(
  locale: CatalogLocale,
  currency: SupportedCurrency,
  applied: { key: string | null; locale: string | null },
): TemplateCatalogResponse {
  const appliedKey = IndustryKeySchema.safeParse(applied.key);
  const appliedLocale = CatalogLocaleSchema.safeParse(applied.locale);
  return TemplateCatalogResponseSchema.parse({
    locale,
    categories: CATEGORY_LIST.map((category) => ({
      key: category.key,
      name: category.name[locale],
      description: category.description[locale],
      subTemplates: category.industryKeys.map((key) =>
        toSubTemplateSummary(getSubTemplate(key), locale, currency),
      ),
    })),
    appliedTemplateKey: appliedKey.success ? appliedKey.data : null,
    appliedTemplateLocale: appliedLocale.success ? appliedLocale.data : null,
  });
}

/** Case/whitespace-insensitive service-name key used for merge dedupe. */
export function serviceNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export interface TemplatesServiceDeps {
  embeddingProvider: EmbeddingProvider;
  logger: Logger;
}

interface PreparedKnowledge {
  title: string;
  document: SubTemplate['locales']['en']['kb'];
  chunks: string[];
  embeddings: number[][];
  contentHash: string;
  hiddenLines: number;
}

interface KnowledgeResult {
  sourceId: string;
  chunksCreated: number;
  hiddenLines: number;
  preserved: boolean;
}

/** The workspace's template KB source for this sub-template + language, if any. */
function findTemplateSource(tx: Tx, tenantId: string, key: IndustryKey, locale: CatalogLocale) {
  return tx.knowledgeSource.findFirst({
    where: { tenantId, templateKey: key, locale },
    select: { id: true, editedAt: true, hiddenLineCount: true },
  });
}

export function createTemplatesService(deps: TemplatesServiceDeps) {
  /**
   * Sanitizes (placeholders hidden, promos disabled), chunks and embeds the
   * template KB OUTSIDE any DB transaction.
   */
  async function prepareKnowledge(
    sub: SubTemplate,
    locale: CatalogLocale,
  ): Promise<PreparedKnowledge> {
    const document = sub.locales[locale].kb;
    const rendered = sanitizeKnowledgeDocument(document);
    const chunks = rendered.text === '' ? [] : chunkText(rendered.text);
    let embeddings: number[][] = [];
    if (chunks.length > 0) {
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
    }
    return {
      title: templateKbTitle(sub, locale),
      document,
      chunks,
      embeddings,
      contentHash: createHash('sha256').update(rendered.text).digest('hex'),
      hiddenLines: rendered.hiddenCount,
    };
  }

  async function applyServices(
    tx: Tx,
    tenantId: string,
    sub: SubTemplate,
    input: {
      mode: ApplyTemplateRequest['mode'];
      locale: CatalogLocale;
      currency: SupportedCurrency;
    },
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

    const toCreate = sub.locales[input.locale].services.filter(
      (s) => !existingKeys.has(serviceNameKey(s.name)),
    );
    if (toCreate.length > 0) {
      await tx.service.createMany({
        data: toCreate.map((s) => ({
          tenantId,
          name: s.name,
          description: s.description ?? null,
          durationMinutes: s.durationMinutes,
          ...starterServicePrice(s.price, input.currency),
          currency: input.currency,
          isActive: true,
        })),
      });
    }
    return { created: toCreate.length, deactivated };
  }

  /**
   * Writes the chosen-language template KB: a structured document + its
   * sanitized chunks, swapped atomically (READY immediately). Other template
   * sources (legacy trilingual FAQs, other sub-templates / languages) are
   * removed so the AI never mixes languages — except owner-edited documents
   * in merge mode. Owner uploads are never touched.
   */
  async function applyKnowledge(
    tx: Tx,
    tenantId: string,
    sub: SubTemplate,
    locale: CatalogLocale,
    mode: ApplyTemplateRequest['mode'],
    prepared: PreparedKnowledge | null,
  ): Promise<KnowledgeResult> {
    await tx.knowledgeSource.deleteMany({
      where: {
        tenantId,
        type: 'FAQ',
        storageKey: null,
        templateKey: null,
        title: { endsWith: LEGACY_FAQ_TITLE_SUFFIX },
      },
    });
    await tx.knowledgeSource.deleteMany({
      where: {
        tenantId,
        templateKey: { not: null },
        NOT: { templateKey: sub.key, locale },
        ...(mode === 'merge' && { editedAt: null }),
      },
    });

    // Re-checked under the advisory lock: an owner edit that landed while the
    // embeddings were computed must not be overwritten in merge mode.
    const existing = await findTemplateSource(tx, tenantId, sub.key, locale);
    if (existing !== null && mode === 'merge' && existing.editedAt !== null) {
      return {
        sourceId: existing.id,
        chunksCreated: 0,
        hiddenLines: existing.hiddenLineCount,
        preserved: true,
      };
    }
    if (prepared === null) {
      // The edited document seen before embedding is gone now (deleted / replaced).
      throw new AppError(
        'CONFLICT',
        'The template knowledge base changed while applying. Please apply the template again.',
      );
    }

    const common = {
      title: prepared.title,
      type: 'FAQ',
      storageKey: null,
      document: prepared.document,
      status: 'READY',
      errorMessage: null,
      contentHash: prepared.contentHash,
      hiddenLineCount: prepared.hiddenLines,
      editedAt: null,
    } as const;
    let sourceId: string;
    if (existing === null) {
      sourceId = (
        await tx.knowledgeSource.create({
          data: {
            tenantId,
            templateKey: sub.key,
            locale,
            ...common,
            indexGeneration: 1,
            indexedGeneration: 1,
          },
          select: { id: true },
        })
      ).id;
    } else {
      // Bumping the generation makes any queued re-index of the old document stale.
      const { indexGeneration } = await tx.knowledgeSource.update({
        where: { id: existing.id },
        data: { ...common, indexGeneration: { increment: 1 } },
        select: { indexGeneration: true },
      });
      await tx.knowledgeSource.update({
        where: { id: existing.id },
        data: { indexedGeneration: indexGeneration },
      });
      sourceId = existing.id;
    }
    await tx.knowledgeChunk.deleteMany({ where: { tenantId, sourceId } });
    if (prepared.chunks.length > 0) {
      await insertChunkRows(tx, {
        tenantId,
        sourceId,
        chunks: prepared.chunks,
        embeddings: prepared.embeddings,
      });
    }
    return {
      sourceId,
      chunksCreated: prepared.chunks.length,
      hiddenLines: prepared.hiddenLines,
      preserved: false,
    };
  }

  return {
    async catalog(tenantId: string, requested: CatalogLocale | undefined) {
      return withTenantContext(tenantId, async (tx) => {
        const ctx = await loadTenantTemplateContext(tx, tenantId);
        const config = await tx.aiConfig.findUnique({
          where: { tenantId },
          select: { appliedTemplateKey: true, appliedTemplateLocale: true },
        });
        return buildTemplateCatalog(requested ?? ctx.defaultLocale, ctx.currency, {
          key: config?.appliedTemplateKey ?? null,
          locale: config?.appliedTemplateLocale ?? null,
        });
      });
    },

    async apply(
      auth: AuthContext,
      industryKey: IndustryKey,
      input: ApplyTemplateRequest,
      correlationId: string,
    ): Promise<ApplyTemplateResponse> {
      const sub = getSubTemplate(industryKey);
      const { locale, keepEdited } = await withTenantContext(auth.tenantId, async (tx) => {
        const ctx = await loadTenantTemplateContext(tx, auth.tenantId);
        const chosen = input.locale ?? ctx.defaultLocale;
        const existing = await findTemplateSource(tx, auth.tenantId, sub.key, chosen);
        return {
          locale: chosen,
          keepEdited: input.mode === 'merge' && existing !== null && existing.editedAt !== null,
        };
      });
      // No embedding work for a document merge mode will keep anyway.
      const prepared = keepEdited ? null : await prepareKnowledge(sub, locale);

      const result = await withTenantContext(auth.tenantId, async (tx) => {
        // Serialize concurrent applies per tenant (double clicks, two tabs).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${auth.tenantId}:template-apply`}))`;

        await ensureAiConfig(tx, auth.tenantId);
        const content = sub.locales[locale];
        await tx.aiConfig.update({
          where: { tenantId: auth.tenantId },
          data: {
            personaName: content.personaName,
            toneOfVoice: sub.toneOfVoice,
            // LLM-facing rules: never passed through the KB sanitizer.
            systemPromptOverride: buildIndustryInstructions(sub, locale),
            fallbackMessage: content.fallbackMessage,
            businessHours: sub.businessHours,
            supportedLanguages: [...DEFAULT_AI_LANGUAGES],
            appliedTemplateKey: sub.key,
            appliedTemplateLocale: locale,
            // Optional per-template engine settings (e.g. auto service: HOURLY + Vision on).
            ...(sub.bookingMode !== undefined && { bookingMode: sub.bookingMode }),
            ...(sub.visionEnabled !== undefined && { visionEnabled: sub.visionEnabled }),
          },
        });

        const { currency } = await loadTenantTemplateContext(tx, auth.tenantId);
        const services = await applyServices(tx, auth.tenantId, sub, {
          mode: input.mode,
          locale,
          currency,
        });
        const knowledge = await applyKnowledge(
          tx,
          auth.tenantId,
          sub,
          locale,
          input.mode,
          prepared,
        );
        const servicesCount = await tx.service.count({
          where: { tenantId: auth.tenantId, isActive: true },
        });

        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'template.applied',
          resourceType: 'industry_template',
          resourceId: knowledge.sourceId,
          metadata: {
            industryKey: sub.key,
            mode: input.mode,
            locale,
            servicesCreated: services.created,
            servicesDeactivated: services.deactivated,
            chunksCreated: knowledge.chunksCreated,
            hiddenLines: knowledge.hiddenLines,
            knowledgePreserved: knowledge.preserved,
          },
          correlationId,
        });

        return {
          industryKey: sub.key,
          locale,
          servicesCount,
          servicesCreated: services.created,
          servicesDeactivated: services.deactivated,
          knowledgeSourceId: knowledge.sourceId,
          chunksCreated: knowledge.chunksCreated,
          hiddenLines: knowledge.hiddenLines,
          knowledgePreserved: knowledge.preserved,
        };
      });

      deps.logger.info(
        {
          tenantId: auth.tenantId,
          industryKey: sub.key,
          locale,
          mode: input.mode,
          servicesCreated: result.servicesCreated,
          chunksCreated: result.chunksCreated,
          knowledgePreserved: result.knowledgePreserved,
          correlationId,
        },
        'industry template applied',
      );
      return ApplyTemplateResponseSchema.parse(result);
    },
  };
}

export type TemplatesService = ReturnType<typeof createTemplatesService>;
