import { type MessageRow, type Prisma, withTenantContext } from '@stratosfera/db';
import {
  type AiConfig,
  AppError,
  type CursorPaginationQuery,
  type DetectedLanguage,
  type KnowledgeCitation,
  type KnowledgeSearchHit,
  type MessagePage,
  type SandboxConversation,
  type SendSandboxMessageRequest,
  type SendSandboxMessageResponse,
  type Telemetry,
  isAfterHours,
  isSupportedCurrency,
  toLocalDate,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import type { Logger } from '../../lib/logger';
import type { AuthContext } from '../auth/auth-context';
import type { EmbeddingProvider } from '../ai/embedding-provider';
import { detectLanguage } from '../ai/language';
import type { AvailabilityService } from '../bookings/availability.service';
import type { BookingService } from '../bookings/booking.service';
import { type BookingToolset, createBookingToolset } from '../bookings/booking-tools';
import {
  type BookingChatContext,
  type CatalogService,
  type ChatTurn,
  LLM_TIMEOUT_MS,
  type LlmGenerateOutput,
  type LlmProvider,
  LlmProviderError,
} from '../ai/llm-provider';
import type { MediaPreprocessor } from '../ai/media-preprocessor';
import { buildSystemPrompt } from '../ai/prompt-builder';
import { retrieveKnowledge } from '../knowledge/rag-retriever';
import { ensureAiConfig, toAiConfigDto, toMessageDto } from '../shared/dto';
import { monthTokensUsed } from '../shared/usage';

type Tx = Prisma.TransactionClient;

export const SANDBOX_HISTORY_LIMIT = 15;
export const SANDBOX_LIST_LIMIT = 50;
export const SANDBOX_RAG_TOP_N = 4;
/** Upcoming bookings of the chat contact exposed to booking tools. */
const UPCOMING_BOOKINGS_LIMIT = 5;
const CITATION_SNIPPET_MAX_CHARS = 240;

const PROVIDER_FAILURE_NOTE =
  'AI provider is unavailable right now. The message was saved — please retry.';

export interface SandboxServiceDeps {
  llmProvider: LlmProvider;
  mediaPreprocessor: MediaPreprocessor;
  embeddingProvider: EmbeddingProvider;
  bookingService: BookingService;
  availabilityService: AvailabilityService;
  logger: Logger;
  now: () => Date;
  llmTimeoutMs?: number;
}

function toCitation(hit: KnowledgeSearchHit): KnowledgeCitation {
  const chars = Array.from(hit.content.replace(/\s+/gu, ' ').trim());
  return {
    sourceId: hit.sourceId,
    sourceTitle: hit.sourceTitle,
    chunkIndex: hit.chunkIndex,
    score: hit.score,
    snippet:
      chars.length <= CITATION_SNIPPET_MAX_CHARS
        ? chars.join('')
        : `${chars.slice(0, CITATION_SNIPPET_MAX_CHARS - 1).join('')}…`,
  };
}

function sandboxContactExternalId(userId: string): string {
  return `sandbox:${userId}`;
}

/** Returns the conversation's contact id; 404 for non-sandbox or foreign ids. */
async function assertSandboxConversation(tx: Tx, id: string): Promise<{ contactId: string }> {
  const conv = await tx.conversation.findFirst({
    where: { id, isSandbox: true },
    select: { contactId: true },
  });
  if (conv === null) throw new AppError('NOT_FOUND', 'Sandbox conversation not found');
  return conv;
}

function toHistory(rows: readonly { senderType: string; body: string }[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const row of rows) {
    if (row.senderType === 'CUSTOMER') turns.push({ role: 'user', content: row.body });
    else if (row.senderType === 'AI' || row.senderType === 'AGENT') {
      turns.push({ role: 'assistant', content: row.body });
    }
  }
  return turns;
}

interface PreparedTurn {
  config: AiConfig;
  tenant: { name: string; timezone: string };
  services: CatalogService[];
  history: ChatTurn[];
  userMessage: MessageRow;
  monthUsed: number;
  afterHours: boolean;
  /** Cheap check in TX1 so tenants without a ready KB never pay for retrieval. */
  hasReadyKnowledge: boolean;
  contactId: string;
  booking: BookingChatContext;
}

export function createSandboxService(deps: SandboxServiceDeps) {
  const { llmProvider, mediaPreprocessor, embeddingProvider, logger, now } = deps;
  const { bookingService, availabilityService } = deps;
  const timeoutMs = deps.llmTimeoutMs ?? LLM_TIMEOUT_MS;

  /** Phase 1 (short TX): validate, enforce budget, load context, persist the customer message. */
  async function prepareTurn(
    auth: AuthContext,
    conversationId: string,
    input: SendSandboxMessageRequest,
    correlationId: string,
  ): Promise<PreparedTurn> {
    return withTenantContext(auth.tenantId, async (tx) => {
      const { contactId } = await assertSandboxConversation(tx, conversationId);
      const current = now();
      const config = toAiConfigDto(await ensureAiConfig(tx, auth.tenantId));
      const monthUsed = await monthTokensUsed(tx, auth.tenantId, current);
      if (monthUsed >= config.monthlyTokenBudget) {
        throw new AppError(
          'TOKEN_BUDGET_EXCEEDED',
          'Monthly AI token budget exhausted. Increase the budget in AI settings to continue.',
        );
      }
      const tenant = await tx.tenant.findUnique({
        where: { id: auth.tenantId },
        select: { name: true, timezone: true },
      });
      if (tenant === null) throw new AppError('NOT_FOUND', 'Workspace not found');

      const serviceRows = await tx.service.findMany({
        where: { isActive: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
      });
      const services: CatalogService[] = serviceRows.flatMap((s) =>
        isSupportedCurrency(s.currency)
          ? [
              {
                id: s.id,
                name: s.name,
                description: s.description,
                durationMinutes: s.durationMinutes,
                priceMinor: s.priceMinor,
                currency: s.currency,
              },
            ]
          : [],
      );

      const recent = await tx.message.findMany({
        where: { conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: SANDBOX_HISTORY_LIMIT,
        select: { senderType: true, body: true },
      });

      const readySource = await tx.knowledgeSource.findFirst({
        where: { status: 'READY' },
        select: { id: true },
      });

      const contact = await tx.contact.findUniqueOrThrow({
        where: { id: contactId },
        select: { displayName: true },
      });
      const upcoming = await tx.booking.findMany({
        where: { contactId, status: 'CONFIRMED', endAt: { gt: current } },
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
        take: UPCOMING_BOOKINGS_LIMIT,
        select: {
          id: true,
          startAt: true,
          endAt: true,
          bookingMode: true,
          service: { select: { name: true } },
          resource: { select: { name: true } },
        },
      });
      const booking: BookingChatContext = {
        bookingMode: config.bookingMode,
        today: toLocalDate(current, tenant.timezone),
        nowIso: current.toISOString(),
        customerName: contact.displayName,
        upcomingBookings: upcoming.map((b) => ({
          id: b.id,
          serviceName: b.service?.name ?? null,
          resourceName: b.resource.name,
          startAt: b.startAt.toISOString(),
          endAt: b.endAt.toISOString(),
          bookingMode: b.bookingMode,
        })),
        businessAddress: config.businessAddress,
        googleMapsUrl: config.googleMapsUrl,
      };

      const afterHours = isAfterHours(current, tenant.timezone, config.businessHours);
      const userMessage = await tx.message.create({
        data: {
          tenantId: auth.tenantId,
          conversationId,
          senderType: 'CUSTOMER',
          senderUserId: auth.userId,
          contentType: input.contentType,
          body: input.body,
          isAfterHours: afterHours,
          correlationId,
          deliveryStatus: 'RECEIVED',
        },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: userMessage.createdAt },
      });

      return {
        config,
        tenant,
        services,
        history: toHistory(recent.reverse()),
        userMessage,
        monthUsed,
        afterHours,
        hasReadyKnowledge: readySource !== null,
        contactId,
        booking,
      };
    });
  }

  /**
   * Graceful degradation: a retrieval failure or timeout is logged and the
   * chat continues without knowledge context instead of failing the turn.
   */
  async function retrieveForTurn(
    tenantId: string,
    turn: PreparedTurn,
    question: string,
    signal: AbortSignal,
    correlationId: string,
  ): Promise<KnowledgeSearchHit[]> {
    if (!turn.hasReadyKnowledge) return [];
    try {
      return await retrieveKnowledge(tenantId, question, {
        embeddingProvider,
        topN: SANDBOX_RAG_TOP_N,
        signal,
      });
    } catch (err: unknown) {
      logger.warn(
        { err, correlationId, provider: embeddingProvider.name },
        'sandbox knowledge retrieval failed; continuing without KB context',
      );
      return [];
    }
  }

  /** Phase 2 (no TX): media preprocessing + LLM call with a hard timeout. */
  async function generate(
    tenantId: string,
    turn: PreparedTurn,
    input: SendSandboxMessageRequest,
    correlationId: string,
    tools: BookingToolset,
  ): Promise<
    | { kind: 'llm'; output: LlmGenerateOutput; hits: KnowledgeSearchHit[] }
    | { kind: 'media_fallback'; text: string; detectedLanguage: DetectedLanguage }
  > {
    const signal = AbortSignal.timeout(timeoutMs);
    const media = await mediaPreprocessor.preprocess(
      { contentType: input.contentType, body: input.body },
      { visionEnabled: turn.config.visionEnabled },
      signal,
    );
    if (media.kind === 'fallback') {
      return {
        kind: 'media_fallback',
        text: media.text,
        detectedLanguage: detectLanguage(input.body),
      };
    }
    const hits = await retrieveForTurn(tenantId, turn, media.text, signal, correlationId);
    const knowledgeChunks = hits.map((h) => ({
      sourceTitle: h.sourceTitle,
      content: h.content,
      score: h.score,
    }));
    const context = {
      knowledgeChunks,
      businessName: turn.tenant.name,
      personaName: turn.config.personaName,
      supportedLanguages: turn.config.supportedLanguages,
      services: turn.services,
      timezone: turn.tenant.timezone,
      businessHours: turn.config.businessHours,
      isAfterHours: turn.afterHours,
      fallbackMessage: turn.config.fallbackMessage,
      booking: turn.booking,
    };
    const systemPrompt = buildSystemPrompt({
      ...context,
      toneOfVoice: turn.config.toneOfVoice,
      systemPromptOverride: turn.config.systemPromptOverride,
    });
    const output = await llmProvider.generateReply(
      {
        model: turn.config.llmModel,
        temperature: turn.config.temperature,
        maxTokens: turn.config.maxTokensPerReply,
        systemPrompt,
        history: turn.history,
        userMessage: media.text,
        context,
        // Tools run outside any DB transaction (each manages its own short TXs).
        tools,
      },
      signal,
    );
    return { kind: 'llm', output, hits };
  }

  return {
    async list(tenantId: string): Promise<SandboxConversation[]> {
      const rows = await withTenantContext(tenantId, (tx) =>
        tx.conversation.findMany({
          where: { isSandbox: true },
          orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
          take: SANDBOX_LIST_LIMIT,
          include: {
            messages: {
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { body: true },
            },
          },
        }),
      );
      return rows.map((c) => ({
        id: c.id,
        createdAt: c.createdAt.toISOString(),
        lastMessageAt: c.lastMessageAt.toISOString(),
        lastMessagePreview: c.messages[0]?.body.slice(0, 140) ?? null,
      }));
    },

    async create(auth: AuthContext): Promise<SandboxConversation> {
      const conv = await withTenantContext(auth.tenantId, async (tx) => {
        const contact = await tx.contact.upsert({
          where: {
            tenantId_channelType_externalUserId: {
              tenantId: auth.tenantId,
              channelType: 'SANDBOX',
              externalUserId: sandboxContactExternalId(auth.userId),
            },
          },
          create: {
            tenantId: auth.tenantId,
            channelType: 'SANDBOX',
            externalUserId: sandboxContactExternalId(auth.userId),
            displayName: 'Sandbox tester',
          },
          update: {},
          select: { id: true },
        });
        return tx.conversation.create({
          data: { tenantId: auth.tenantId, contactId: contact.id, isSandbox: true, mode: 'AI' },
        });
      });
      return {
        id: conv.id,
        createdAt: conv.createdAt.toISOString(),
        lastMessageAt: conv.lastMessageAt.toISOString(),
        lastMessagePreview: null,
      };
    },

    /** Newest first; `nextCursor` pages towards older messages. */
    async listMessages(
      tenantId: string,
      conversationId: string,
      query: CursorPaginationQuery,
    ): Promise<MessagePage> {
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const rows = await withTenantContext(tenantId, async (tx) => {
        await assertSandboxConversation(tx, conversationId);
        return tx.message.findMany({
          where: {
            conversationId,
            ...(cursor !== null && {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
        });
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toMessageDto),
        nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
      };
    },

    async remove(tenantId: string, conversationId: string): Promise<void> {
      const { count } = await withTenantContext(tenantId, (tx) =>
        // isSandbox guard: this endpoint can never delete a real customer thread.
        tx.conversation.deleteMany({ where: { id: conversationId, isSandbox: true } }),
      );
      if (count === 0) throw new AppError('NOT_FOUND', 'Sandbox conversation not found');
    },

    /**
     * Three isolated phases — no DB transaction is ever held open across the
     * LLM HTTP call: (1) short TX persist customer message, (2) LLM outside TX,
     * (3) short TX persist reply + usage.
     */
    async sendMessage(
      auth: AuthContext,
      conversationId: string,
      input: SendSandboxMessageRequest,
      correlationId: string,
    ): Promise<SendSandboxMessageResponse> {
      const turn = await prepareTurn(auth, conversationId, input, correlationId);
      const tools = createBookingToolset({
        tenantId: auth.tenantId,
        timezone: turn.tenant.timezone,
        conversationId,
        messageId: turn.userMessage.id,
        contactId: turn.contactId,
        correlationId,
        bookingService,
        availabilityService,
      });

      let result: Awaited<ReturnType<typeof generate>>;
      try {
        result = await generate(auth.tenantId, turn, input, correlationId, tools);
      } catch (err: unknown) {
        const providerError = err instanceof LlmProviderError ? err : null;
        logger.error(
          {
            err:
              providerError === null
                ? err
                : {
                    name: providerError.name,
                    kind: providerError.kind,
                    httpStatus: providerError.httpStatus,
                  },
            correlationId,
            conversationId,
            provider: llmProvider.name,
          },
          'sandbox llm generation failed',
        );
        try {
          await withTenantContext(auth.tenantId, async (tx) => {
            const note = await tx.message.create({
              data: {
                tenantId: auth.tenantId,
                conversationId,
                senderType: 'SYSTEM',
                body: PROVIDER_FAILURE_NOTE,
                isAfterHours: turn.afterHours,
                correlationId,
                deliveryStatus: 'FAILED',
              },
            });
            await tx.conversation.update({
              where: { id: conversationId },
              data: { lastMessageAt: note.createdAt },
            });
          });
        } catch (dbErr: unknown) {
          // Secondary failure must not mask the primary one: the client still gets AI_PROVIDER_ERROR.
          logger.error(
            { err: dbErr, correlationId, conversationId },
            'failed to persist provider-failure note',
          );
        }
        throw new AppError(
          'AI_PROVIDER_ERROR',
          'The AI provider failed to respond. Please retry.',
          {
            cause: err,
          },
        );
      }

      const replyText = result.kind === 'llm' ? result.output.text : result.text;
      const assistant = await withTenantContext(auth.tenantId, async (tx) => {
        const message = await tx.message.create({
          data: {
            tenantId: auth.tenantId,
            conversationId,
            senderType: 'AI',
            body: replyText,
            isAfterHours: turn.afterHours,
            correlationId,
            deliveryStatus: 'SENT',
          },
        });
        if (result.kind === 'llm') {
          await tx.aiUsageLog.create({
            data: {
              tenantId: auth.tenantId,
              conversationId,
              model: result.output.model,
              promptTokens: result.output.promptTokens,
              completionTokens: result.output.completionTokens,
              estimatedCostUsdMicros: result.output.estimatedCostUsdMicros,
              latencyMs: result.output.latencyMs,
              correlationId,
            },
          });
        }
        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: message.createdAt },
        });
        return message;
      });

      const usage =
        result.kind === 'llm'
          ? result.output
          : {
              model: 'none',
              promptTokens: 0,
              completionTokens: 0,
              estimatedCostUsdMicros: 0,
              latencyMs: 0,
            };
      const telemetry: Telemetry = {
        provider: result.kind === 'llm' ? llmProvider.name : 'none',
        model: usage.model,
        latencyMs: usage.latencyMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.promptTokens + usage.completionTokens,
        estimatedCostUsdMicros: usage.estimatedCostUsdMicros,
        isAfterHours: turn.afterHours,
        detectedLanguage:
          result.kind === 'llm' ? result.output.detectedLanguage : result.detectedLanguage,
        mediaFallback: result.kind === 'media_fallback',
        monthTokensUsed: turn.monthUsed + usage.promptTokens + usage.completionTokens,
        monthlyTokenBudget: turn.config.monthlyTokenBudget,
        correlationId,
        citations: result.kind === 'llm' ? result.hits.map(toCitation) : [],
      };
      const bookingAction = tools.lastAction();
      if (bookingAction !== undefined) telemetry.bookingAction = bookingAction;

      return {
        userMessage: toMessageDto(turn.userMessage),
        assistantMessage: toMessageDto(assistant),
        telemetry,
      };
    },
  };
}

export type SandboxService = ReturnType<typeof createSandboxService>;
