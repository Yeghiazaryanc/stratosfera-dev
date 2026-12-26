import { type MessageRow, type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type CursorPaginationQuery,
  type KnowledgeCitation,
  type KnowledgeSearchHit,
  type MediaKind,
  type MediaTelemetry,
  type MessageContentType,
  type MessagePage,
  SANDBOX_AUDIO_MAX_BYTES,
  SANDBOX_IMAGE_MAX_BYTES,
  SANDBOX_IMAGE_MIME_TYPES,
  type SandboxConversation,
  type SandboxMediaMime,
  SandboxMediaMimeSchema,
  type SendSandboxMediaFields,
  type SendSandboxMessageRequest,
  type SendSandboxMessageResponse,
  type SubscriptionStatus,
  type Telemetry,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import type { Logger } from '../../lib/logger';
import { SerialQueueFullError } from '../../lib/serial';
import { ObjectNotFoundError, type ObjectStorage } from '../../lib/storage/object-storage';
import type { AuthContext } from '../auth/auth-context';
import { effectiveStatus, isEntitled, loadSubscription } from '../billing/quota.service';
import type { EmbeddingProvider } from '../ai/embedding-provider';
import { type MediaProvider, MediaProviderError, type MediaTokenUsage } from '../ai/media-provider';
import { MEDIA_EXT_BY_MIME, normalizeDeclaredMime, sniffMediaType } from '../ai/media-sniff';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import type { AvailabilityService } from '../bookings/availability.service';
import type { BookingService } from '../bookings/booking.service';
import type { BookingToolset } from '../bookings/booking-tools';
import type { WaitlistService } from '../bookings/waitlist.service';
import { type LlmProvider, LlmProviderError } from '../ai/llm-provider';
import type { MediaPreprocessor } from '../ai/media-preprocessor';
import {
  type GenerateResult,
  type MediaUnderstanding,
  TURN_HISTORY_LIMIT,
  TURN_RAG_TOP_N,
  TokenBudgetExceededError,
  type TurnContext,
  buildMediaKey,
  createAiTurnEngine,
  detectedLanguageOf,
  loadTurnContext,
  persistUsage,
  replyTextOf,
} from '../conversation/ai-turn-engine';
import { toMessageDto } from '../shared/dto';

type Tx = Prisma.TransactionClient;

export const SANDBOX_HISTORY_LIMIT = TURN_HISTORY_LIMIT;
export const SANDBOX_LIST_LIMIT = 50;
export const SANDBOX_RAG_TOP_N = TURN_RAG_TOP_N;
const CITATION_SNIPPET_MAX_CHARS = 240;

const PROVIDER_FAILURE_NOTE =
  'AI provider is unavailable right now. The message was saved — please retry.';
/** Read ceiling for serving stored media (uploads ≤ 10 MB, TTS replies smaller). */
const MEDIA_READ_MAX_BYTES = 12 * 1024 * 1024;

export interface SandboxServiceDeps {
  llmProvider: LlmProvider;
  mediaPreprocessor: MediaPreprocessor;
  mediaProvider: MediaProvider;
  storage: ObjectStorage;
  /** Smart Follow-Up producer (absent → follow-ups are not scheduled). */
  engagement?: EngagementScheduler;
  embeddingProvider: EmbeddingProvider;
  bookingService: BookingService;
  availabilityService: AvailabilityService;
  waitlistService: WaitlistService;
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

/** A turn context plus the customer message persisted in phase 1. */
type PreparedTurn = TurnContext & { userMessage: MessageRow };

/** The customer message persisted in phase 1. */
interface CustomerInput {
  contentType: MessageContentType;
  body: string;
  media?: { storageKey: string; mimeType: SandboxMediaMime };
}

/** A validated, sniffed upload (pure; no I/O yet). */
export interface ValidatedUpload {
  kind: MediaKind;
  mimeType: SandboxMediaMime;
  ext: string;
  bytes: Buffer;
  filename: string;
}

export interface UploadedFileInput {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
}

/**
 * Pure upload validation: the sniffed magic bytes decide the type (the
 * declared MIME must agree unless the client sent a generic one), then the
 * per-kind size ceiling applies.
 */
export function validateSandboxUpload(file: UploadedFileInput): ValidatedUpload {
  const sniffed = sniffMediaType(file.buffer);
  if (sniffed === null) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Unsupported file. Attach a JPEG, PNG or WebP image, or a voice note.',
      {
        fieldErrors: { file: ['Unsupported file type'] },
      },
    );
  }
  const declared = normalizeDeclaredMime(file.mimetype);
  const generic = declared === '' || declared === 'application/octet-stream';
  const declaredParsed = SandboxMediaMimeSchema.safeParse(declared);
  if (!generic && (!declaredParsed.success || declaredParsed.data !== sniffed)) {
    throw new AppError('VALIDATION_ERROR', 'The file content does not match its declared type.', {
      fieldErrors: { file: ['File type mismatch'] },
    });
  }
  const isImage = (SANDBOX_IMAGE_MIME_TYPES as readonly string[]).includes(sniffed);
  const max = isImage ? SANDBOX_IMAGE_MAX_BYTES : SANDBOX_AUDIO_MAX_BYTES;
  if (file.buffer.byteLength > max) {
    const message = isImage
      ? 'Images must be 5 MB or smaller'
      : 'Voice notes must be 10 MB or smaller';
    throw new AppError('PAYLOAD_TOO_LARGE', message, { fieldErrors: { file: [message] } });
  }
  const ext = MEDIA_EXT_BY_MIME[sniffed];
  // Server-chosen name (language hint kept for the deterministic mock STT).
  const hint = /^(hy|ru|en)[-_.]/iu.exec(file.originalname)?.[1]?.toLowerCase() ?? 'voice';
  return {
    kind: isImage ? 'IMAGE' : 'AUDIO',
    mimeType: sniffed,
    ext,
    bytes: file.buffer,
    filename: `${hint}-note.${ext}`,
  };
}

export function buildSandboxMediaKey(tenantId: string, ext: string): string {
  return buildMediaKey(tenantId, ext);
}

/** What phase 3 needs besides the LLM result. */
interface FinishOptions {
  /** Text the customer effectively asked (typed text, transcript or vision context). */
  customerText: string;
  /** STT transcript / Vision summary persisted on the customer message. */
  customerTranscript?: string;
  /** Extra usage rows (vision tokens, STT / TTS estimates). */
  mediaUsage: MediaTokenUsage[];
  /** Explicit voice-reply preview requested from the sandbox UI. */
  voicePreview: boolean;
  mediaTelemetry?: MediaTelemetry;
}

export function createSandboxService(deps: SandboxServiceDeps) {
  const { llmProvider, logger, now } = deps;
  const { mediaProvider, storage } = deps;
  const engine = createAiTurnEngine({
    llmProvider,
    mediaPreprocessor: deps.mediaPreprocessor,
    mediaProvider,
    storage,
    embeddingProvider: deps.embeddingProvider,
    bookingService: deps.bookingService,
    availabilityService: deps.availabilityService,
    waitlistService: deps.waitlistService,
    ...(deps.engagement !== undefined && { engagement: deps.engagement }),
    logger,
    ...(deps.llmTimeoutMs !== undefined && { llmTimeoutMs: deps.llmTimeoutMs }),
  });

  /** Phase 1 (short TX): validate, enforce budget, load context, persist the customer message. */
  async function prepareTurn(
    auth: AuthContext,
    conversationId: string,
    input: CustomerInput,
    correlationId: string,
  ): Promise<PreparedTurn> {
    return withTenantContext(auth.tenantId, async (tx) => {
      const { contactId } = await assertSandboxConversation(tx, conversationId);
      const current = now();
      let ctx: TurnContext;
      try {
        ctx = await loadTurnContext(tx, {
          tenantId: auth.tenantId,
          conversationId,
          contactId,
          now: current,
        });
      } catch (err: unknown) {
        if (err instanceof TokenBudgetExceededError) {
          throw new AppError(
            'TOKEN_BUDGET_EXCEEDED',
            'Monthly AI token budget exhausted. Increase the budget in AI settings to continue.',
          );
        }
        throw err;
      }
      const userMessage = await tx.message.create({
        data: {
          tenantId: auth.tenantId,
          conversationId,
          senderType: 'CUSTOMER',
          senderUserId: auth.userId,
          contentType: input.contentType,
          body: input.body,
          isAfterHours: ctx.afterHours,
          correlationId,
          deliveryStatus: 'RECEIVED',
          ...(input.media !== undefined && {
            mediaStorageKey: input.media.storageKey,
            mediaMimeType: input.media.mimeType,
          }),
        },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: userMessage.createdAt,
          lastCustomerMessageAt: userMessage.createdAt,
        },
      });
      return { ...ctx, userMessage };
    });
  }

  async function bestEffortDelete(key: string, correlationId: string): Promise<void> {
    try {
      await storage.deleteObject(key);
    } catch (err: unknown) {
      logger.warn({ err, correlationId }, 'failed to delete sandbox media object');
    }
  }

  /**
   * Provider failure: persist a SYSTEM note (best-effort) and surface
   * AI_PROVIDER_ERROR. The customer message is already saved.
   */
  async function failTurn(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    correlationId: string,
    err: unknown,
    stage: 'llm' | 'media',
  ): Promise<never> {
    const providerError =
      err instanceof LlmProviderError || err instanceof MediaProviderError ? err : null;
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
        provider: stage === 'llm' ? llmProvider.name : mediaProvider.mode,
        stage,
      },
      stage === 'llm' ? 'sandbox llm generation failed' : 'sandbox media understanding failed',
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
    throw new AppError('AI_PROVIDER_ERROR', 'The AI provider failed to respond. Please retry.', {
      cause: err,
    });
  }

  async function generateOrFail(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    input: { contentType: MessageContentType; body: string },
    correlationId: string,
    tools: BookingToolset,
    voicePreview: boolean,
  ): Promise<GenerateResult> {
    try {
      // Mirrors `synthesizeVoice`: a forced preview or the config switch.
      return await engine.generate(auth.tenantId, turn, input, correlationId, tools, {
        voiceReplyActive: voicePreview || turn.config.voiceReplyEnabled,
      });
    } catch (err: unknown) {
      return failTurn(auth, conversationId, turn, correlationId, err, 'llm');
    }
  }

  function toolsFor(
    auth: AuthContext,
    turn: PreparedTurn,
    conversationId: string,
    correlationId: string,
  ): BookingToolset {
    return engine.bookingToolset({
      tenantId: auth.tenantId,
      ctx: turn,
      conversationId,
      messageId: turn.userMessage.id,
      correlationId,
      // Live Test Chat keeps full booking even without a connected calendar.
      channel: { mode: 'sandbox' },
    });
  }

  /** Phase 2a (no TX): Vision or STT with a hard timeout. */
  async function understandMediaOrFail(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    upload: ValidatedUpload,
    typed: string,
    correlationId: string,
  ): Promise<MediaUnderstanding> {
    try {
      return await engine.understandMedia(
        turn,
        {
          kind: upload.kind,
          load: () => Promise.resolve(upload.bytes),
          mimeType: upload.mimeType,
          filename: upload.filename,
        },
        typed,
      );
    } catch (err: unknown) {
      if (err instanceof SerialQueueFullError) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Media processing is busy. Please retry.', {
          cause: err,
        });
      }
      return failTurn(auth, conversationId, turn, correlationId, err, 'media');
    }
  }

  /** Phase 3 (short TX): persist reply, transcript and usage; build telemetry. */
  async function finishTurn(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    result: GenerateResult,
    correlationId: string,
    tools: BookingToolset,
    options: FinishOptions,
  ): Promise<SendSandboxMessageResponse> {
    const replyText = replyTextOf(result);
    const detectedLanguage = detectedLanguageOf(result);
    const voice = await engine.synthesizeVoice(
      auth.tenantId,
      turn,
      replyText,
      detectedLanguage,
      options.voicePreview,
      correlationId,
    );
    const mediaUsage = voice === null ? options.mediaUsage : [...options.mediaUsage, voice.usage];

    const { assistant, customer } = await withTenantContext(auth.tenantId, async (tx) => {
      const customerRow =
        options.customerTranscript === undefined
          ? turn.userMessage
          : await tx.message.update({
              where: { id: turn.userMessage.id },
              data: { mediaTranscript: options.customerTranscript },
            });
      const message = await tx.message.create({
        data: {
          tenantId: auth.tenantId,
          conversationId,
          senderType: 'AI',
          body: replyText,
          isAfterHours: turn.afterHours,
          correlationId,
          deliveryStatus: 'SENT',
          ...(voice !== null && {
            isVoiceReply: true,
            mediaStorageKey: voice.storageKey,
            mediaMimeType: voice.mimeType,
          }),
        },
      });
      await persistUsage(tx, {
        tenantId: auth.tenantId,
        conversationId,
        result,
        mediaUsage,
        correlationId,
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: message.createdAt },
      });
      return { assistant: message, customer: customerRow };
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
    const mediaTokens = options.mediaUsage.reduce(
      (sum, u) => sum + u.promptTokens + u.completionTokens,
      0,
    );
    const telemetry: Telemetry = {
      provider: result.kind === 'llm' ? llmProvider.name : 'none',
      model: usage.model,
      latencyMs: usage.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.promptTokens + usage.completionTokens,
      estimatedCostUsdMicros: usage.estimatedCostUsdMicros,
      isAfterHours: turn.afterHours,
      detectedLanguage,
      mediaFallback: result.kind === 'media_fallback',
      monthTokensUsed: turn.monthUsed + usage.promptTokens + usage.completionTokens + mediaTokens,
      monthlyTokenBudget: turn.config.monthlyTokenBudget,
      correlationId,
      citations: result.kind === 'llm' ? result.hits.map(toCitation) : [],
    };
    const bookingAction = tools.lastAction();
    if (bookingAction !== undefined) telemetry.bookingAction = bookingAction;
    if (options.mediaTelemetry !== undefined || voice !== null) {
      telemetry.media = {
        ...options.mediaTelemetry,
        voiceReplyGenerated: voice !== null,
        providerMode: mediaProvider.mode,
      };
    }

    const booked = bookingAction?.action === 'booked' || bookingAction?.action === 'rescheduled';
    await engine.maybeScheduleFollowUp({
      tenantId: auth.tenantId,
      conversationId,
      ctx: turn,
      trigger: { id: turn.userMessage.id, createdAt: turn.userMessage.createdAt },
      customerText: options.customerText,
      booked,
      correlationId,
    });

    return {
      userMessage: toMessageDto(customer),
      assistantMessage: toMessageDto(assistant),
      telemetry,
    };
  }

  return {
    /** Sandbox AI costs real money, so it needs a running trial or an active plan. */
    async requireActivePlan(tenantId: string): Promise<SubscriptionStatus> {
      const current = now();
      const sub = await withTenantContext(tenantId, (tx) =>
        loadSubscription(tx, tenantId, current),
      );
      const status = effectiveStatus(sub, current);
      if (!isEntitled(status)) {
        throw new AppError(
          'SUBSCRIPTION_REQUIRED',
          'Your trial or subscription is not active. Choose a plan in Billing to use the test chat.',
        );
      }
      return status;
    },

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
      const mediaKeys = await withTenantContext(tenantId, async (tx) => {
        const media = await tx.message.findMany({
          where: {
            conversationId,
            conversation: { isSandbox: true },
            mediaStorageKey: { not: null },
          },
          select: { mediaStorageKey: true },
        });
        // isSandbox guard: this endpoint can never delete a real customer thread.
        const { count } = await tx.conversation.deleteMany({
          where: { id: conversationId, isSandbox: true },
        });
        if (count === 0) throw new AppError('NOT_FOUND', 'Sandbox conversation not found');
        return media.flatMap((m) => (m.mediaStorageKey === null ? [] : [m.mediaStorageKey]));
      });
      for (const key of mediaKeys) await bestEffortDelete(key, 'sandbox-remove');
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
      const tools = toolsFor(auth, turn, conversationId, correlationId);
      const result = await generateOrFail(
        auth,
        conversationId,
        turn,
        input,
        correlationId,
        tools,
        false,
      );
      return finishTurn(auth, conversationId, turn, result, correlationId, tools, {
        customerText: input.body,
        mediaUsage: [],
        voicePreview: false,
      });
    },

    /**
     * Multimodal turn (image or voice note). Upload to storage, Vision / STT,
     * LLM and optional TTS all run strictly outside DB transactions.
     */
    async sendMedia(
      auth: AuthContext,
      conversationId: string,
      upload: ValidatedUpload,
      fields: SendSandboxMediaFields,
      correlationId: string,
    ): Promise<SendSandboxMessageResponse> {
      const storageKey = buildSandboxMediaKey(auth.tenantId, upload.ext);
      await storage.putObject({
        key: storageKey,
        contentType: upload.mimeType,
        body: upload.bytes,
      });
      const typed = fields.text ?? '';
      let turn: PreparedTurn;
      try {
        turn = await prepareTurn(
          auth,
          conversationId,
          {
            contentType: upload.kind,
            body: typed,
            media: { storageKey, mimeType: upload.mimeType },
          },
          correlationId,
        );
      } catch (err: unknown) {
        await bestEffortDelete(storageKey, correlationId);
        throw err;
      }
      const tools = toolsFor(auth, turn, conversationId, correlationId);
      const mediaTelemetry: MediaTelemetry = {
        inputType: upload.kind,
        providerMode: mediaProvider.mode,
      };

      if (!turn.config.visionEnabled) {
        // Image & voice understanding is off: polite fallback, no provider call.
        const result = await generateOrFail(
          auth,
          conversationId,
          turn,
          { contentType: upload.kind, body: typed },
          correlationId,
          tools,
          fields.voiceReply,
        );
        return finishTurn(auth, conversationId, turn, result, correlationId, tools, {
          customerText: typed,
          mediaUsage: [],
          voicePreview: fields.voiceReply,
          mediaTelemetry,
        });
      }

      const understood = await understandMediaOrFail(
        auth,
        conversationId,
        turn,
        upload,
        typed,
        correlationId,
      );
      if (upload.kind === 'AUDIO') mediaTelemetry.transcript = understood.summary;
      else mediaTelemetry.visionSummary = understood.summary;

      const result = await generateOrFail(
        auth,
        conversationId,
        turn,
        { contentType: 'TEXT', body: understood.llmText },
        correlationId,
        tools,
        fields.voiceReply,
      );
      return finishTurn(auth, conversationId, turn, result, correlationId, tools, {
        customerText: understood.intentText,
        customerTranscript: understood.summary,
        mediaUsage: understood.usage,
        voicePreview: fields.voiceReply,
        mediaTelemetry,
      });
    },

    /** Stored media of a sandbox message (customer upload or AI voice reply); 404 otherwise. */
    async getMedia(
      tenantId: string,
      messageId: string,
    ): Promise<{ body: Buffer; mimeType: string }> {
      const row = await withTenantContext(tenantId, (tx) =>
        tx.message.findFirst({
          where: {
            id: messageId,
            conversation: { isSandbox: true },
            mediaStorageKey: { not: null },
          },
          select: { mediaStorageKey: true, mediaMimeType: true },
        }),
      );
      const storageKey = row?.mediaStorageKey ?? null;
      const mimeType = row?.mediaMimeType ?? null;
      if (storageKey === null || mimeType === null) {
        throw new AppError('NOT_FOUND', 'Media not found');
      }
      try {
        const body = await storage.getObjectBuffer(storageKey, MEDIA_READ_MAX_BYTES);
        return { body, mimeType };
      } catch (err: unknown) {
        if (err instanceof ObjectNotFoundError) {
          throw new AppError('NOT_FOUND', 'Media not found', { cause: err });
        }
        throw err;
      }
    },
  };
}

export type SandboxService = ReturnType<typeof createSandboxService>;
