import { randomUUID } from 'node:crypto';
import { type MessageRow, type Prisma, withTenantContext } from '@stratosfera/db';
import {
  type AiConfig,
  AppError,
  type CursorPaginationQuery,
  type DetectedLanguage,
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
  TTS_LANGUAGES,
  type Telemetry,
  isAfterHours,
  isSupportedCurrency,
  toLocalDate,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import type { Logger } from '../../lib/logger';
import { ObjectNotFoundError, type ObjectStorage } from '../../lib/storage/object-storage';
import type { AuthContext } from '../auth/auth-context';
import type { EmbeddingProvider } from '../ai/embedding-provider';
import { detectLanguage, replyLanguage } from '../ai/language';
import {
  MEDIA_TIMEOUT_MS,
  type MediaProvider,
  MediaProviderError,
  type MediaTokenUsage,
} from '../ai/media-provider';
import { MEDIA_EXT_BY_MIME, normalizeDeclaredMime, sniffMediaType } from '../ai/media-sniff';
import { AUDIO_PRICING } from '../ai/pricing';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import { isPriceOrAvailabilityInquiry } from '../engagement/intent';
import type { AvailabilityService } from '../bookings/availability.service';
import type { BookingService } from '../bookings/booking.service';
import { type BookingToolset, createBookingToolset } from '../bookings/booking-tools';
import type { WaitlistService } from '../bookings/waitlist.service';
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
/** Read ceiling for serving stored media (uploads ≤ 10 MB, TTS replies smaller). */
const MEDIA_READ_MAX_BYTES = 12 * 1024 * 1024;
const VOICE_LANGUAGES: readonly string[] = TTS_LANGUAGES;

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
  return `tenants/${tenantId}/media/${randomUUID()}.${ext}`;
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
  const { llmProvider, mediaPreprocessor, embeddingProvider, logger, now } = deps;
  const { mediaProvider, storage, engagement } = deps;
  const { bookingService, availabilityService, waitlistService } = deps;
  const timeoutMs = deps.llmTimeoutMs ?? LLM_TIMEOUT_MS;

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

      const afterHours = isAfterHours(current, tenant.timezone, config.businessHours, {
        is24x7: config.is24x7,
      });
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
          ...(input.media !== undefined && {
            mediaStorageKey: input.media.storageKey,
            mediaMimeType: input.media.mimeType,
          }),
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
    input: { contentType: MessageContentType; body: string },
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
      is24x7: turn.config.is24x7,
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

  function toolsFor(
    auth: AuthContext,
    turn: PreparedTurn,
    conversationId: string,
    correlationId: string,
  ): BookingToolset {
    return createBookingToolset({
      tenantId: auth.tenantId,
      timezone: turn.tenant.timezone,
      conversationId,
      messageId: turn.userMessage.id,
      contactId: turn.contactId,
      correlationId,
      bookingService,
      availabilityService,
      waitlistService,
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
  ): Promise<Awaited<ReturnType<typeof generate>>> {
    try {
      return await generate(auth.tenantId, turn, input, correlationId, tools);
    } catch (err: unknown) {
      return failTurn(auth, conversationId, turn, correlationId, err, 'llm');
    }
  }

  /** Language the customer most likely wants (typed text, else the tenant's first language). */
  function languageHintFor(turn: PreparedTurn, typed: string): string {
    if (typed.trim() !== '') return replyLanguage(detectLanguage(typed));
    return turn.config.supportedLanguages[0] ?? 'en';
  }

  /** Phase 2a (no TX): Vision or STT with a hard timeout. */
  async function understandMediaOrFail(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    upload: ValidatedUpload,
    typed: string,
    correlationId: string,
  ): Promise<{ summary: string; llmText: string; intentText: string; usage: MediaTokenUsage[] }> {
    const signal = AbortSignal.timeout(MEDIA_TIMEOUT_MS);
    try {
      if (upload.kind === 'AUDIO') {
        const stt = await mediaProvider.transcribeAudio(
          { audioBuffer: upload.bytes, mimeType: upload.mimeType, filename: upload.filename },
          signal,
        );
        if (stt.transcript === '') {
          throw new MediaProviderError('invalid_response', 'Empty transcript');
        }
        const llmText = typed === '' ? stt.transcript : `${typed}\n\n${stt.transcript}`;
        const minutes = Math.max(1, Math.ceil((stt.durationSec ?? 60) / 60));
        return {
          summary: stt.transcript,
          llmText,
          intentText: llmText,
          usage: [
            {
              model: mediaProvider.mode === 'mock' ? 'mock-stt' : 'stt',
              promptTokens: 0,
              completionTokens: 0,
              estimatedCostUsdMicros:
                mediaProvider.mode === 'mock' ? 0 : minutes * AUDIO_PRICING.sttMicrosPerMinute,
            },
          ],
        };
      }
      const catalog = turn.services.map((svc) => svc.name).slice(0, 40);
      const vision = await mediaProvider.analyzeImage(
        {
          imageBuffer: upload.bytes,
          mimeType: upload.mimeType,
          prompt:
            `Describe what the customer is showing and which service they most likely want.` +
            (catalog.length > 0 ? ` The business offers: ${catalog.join('; ')}.` : '') +
            (typed === '' ? '' : ` The customer wrote: "${typed}".`),
          languageHint: languageHintFor(turn, typed),
        },
        signal,
      );
      const photoNote = `[The customer sent a photo. Photo description: ${vision.description}]`;
      const llmText = typed === '' ? photoNote : `${typed}\n\n${photoNote}`;
      return {
        summary: vision.description,
        llmText,
        // A bare photo is a "how much / can you do this?" inquiry by nature.
        intentText: typed === '' ? 'price of the service in the photo' : typed,
        usage: [vision.tokenUsage],
      };
    } catch (err: unknown) {
      return failTurn(auth, conversationId, turn, correlationId, err, 'media');
    }
  }

  /** Phase 2b (no TX): optional TTS reply, stored before TX2. Failures degrade to text-only. */
  async function maybeSynthesizeVoice(
    tenantId: string,
    turn: PreparedTurn,
    replyText: string,
    detected: DetectedLanguage,
    voicePreview: boolean,
    correlationId: string,
  ): Promise<{ storageKey: string; mimeType: string; usage: MediaTokenUsage } | null> {
    const language = replyLanguage(detected);
    const wanted =
      voicePreview || (turn.config.voiceReplyEnabled && VOICE_LANGUAGES.includes(language));
    if (!wanted || replyText.trim() === '') return null;
    try {
      const speech = await mediaProvider.synthesizeSpeech(
        { text: replyText, voice: turn.config.voiceId, language },
        AbortSignal.timeout(MEDIA_TIMEOUT_MS),
      );
      const ext = speech.mimeType === 'audio/wav' ? 'wav' : 'mp3';
      const storageKey = buildSandboxMediaKey(tenantId, ext);
      await storage.putObject({
        key: storageKey,
        contentType: speech.mimeType,
        body: speech.audioBuffer,
      });
      return {
        storageKey,
        mimeType: speech.mimeType,
        usage: {
          model: mediaProvider.mode === 'mock' ? 'mock-tts' : 'tts',
          promptTokens: 0,
          completionTokens: 0,
          estimatedCostUsdMicros:
            mediaProvider.mode === 'mock'
              ? 0
              : Array.from(replyText).length * AUDIO_PRICING.ttsMicrosPerChar,
        },
      };
    } catch (err: unknown) {
      logger.warn(
        {
          err:
            err instanceof MediaProviderError
              ? { kind: err.kind, httpStatus: err.httpStatus }
              : err,
          correlationId,
          provider: mediaProvider.mode,
        },
        'voice reply synthesis failed; replying with text only',
      );
      return null;
    }
  }

  /** Best-effort Smart Follow-Up scheduling after an unbooked price / availability inquiry. */
  async function maybeScheduleFollowUp(
    tenantId: string,
    conversationId: string,
    turn: PreparedTurn,
    customerText: string,
    booked: boolean,
    correlationId: string,
  ): Promise<void> {
    if (engagement === undefined || !turn.config.smartFollowUpEnabled || booked) return;
    if (!isPriceOrAvailabilityInquiry(customerText)) return;
    try {
      await engagement.scheduleFollowUp(
        {
          tenantId,
          conversationId,
          triggerMessageId: turn.userMessage.id,
          triggerAt: turn.userMessage.createdAt,
          delayMinutes: turn.config.followUpDelayMinutes,
        },
        correlationId,
      );
    } catch (err: unknown) {
      logger.error({ err, correlationId, conversationId }, 'follow-up scheduling failed');
    }
  }

  /** Phase 3 (short TX): persist reply, transcript and usage; build telemetry. */
  async function finishTurn(
    auth: AuthContext,
    conversationId: string,
    turn: PreparedTurn,
    result: Awaited<ReturnType<typeof generate>>,
    correlationId: string,
    tools: BookingToolset,
    options: FinishOptions,
  ): Promise<SendSandboxMessageResponse> {
    const replyText = result.kind === 'llm' ? result.output.text : result.text;
    const detectedLanguage =
      result.kind === 'llm' ? result.output.detectedLanguage : result.detectedLanguage;
    const voice = await maybeSynthesizeVoice(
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
      const usageRows = [
        ...(result.kind === 'llm' ? [result.output] : []),
        ...mediaUsage.map((u) => ({ ...u, latencyMs: 0 })),
      ];
      for (const usage of usageRows) {
        await tx.aiUsageLog.create({
          data: {
            tenantId: auth.tenantId,
            conversationId,
            model: usage.model,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            estimatedCostUsdMicros: usage.estimatedCostUsdMicros,
            latencyMs: usage.latencyMs,
            correlationId,
          },
        });
      }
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
    await maybeScheduleFollowUp(
      auth.tenantId,
      conversationId,
      turn,
      options.customerText,
      booked,
      correlationId,
    );

    return {
      userMessage: toMessageDto(customer),
      assistantMessage: toMessageDto(assistant),
      telemetry,
    };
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
      const result = await generateOrFail(auth, conversationId, turn, input, correlationId, tools);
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
