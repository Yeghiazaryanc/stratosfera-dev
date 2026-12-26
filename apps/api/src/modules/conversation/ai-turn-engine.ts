import { randomUUID } from 'node:crypto';
import type { Prisma } from '@stratosfera/db';
import {
  type AiConfig,
  type DetectedLanguage,
  type KnowledgeSearchHit,
  type MessageContentType,
  PriceStatusSchema,
  TTS_LANGUAGES,
  isAfterHours,
  type Weekday,
  isSupportedCurrency,
  toLocalDate,
  toLocalTime,
  weekdayOfLocalDate,
  buildLocalDateMap,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { createSerialRunner } from '../../lib/serial';
import type { ObjectStorage } from '../../lib/storage/object-storage';
import type { EmbeddingProvider } from '../ai/embedding-provider';
import { detectLanguage, languageTagOf } from '../ai/language';
import {
  type BookingChatContext,
  type CatalogService,
  type ChatTurn,
  LLM_TIMEOUT_MS,
  type LlmGenerateOutput,
  type LlmProvider,
} from '../ai/llm-provider';
import type { MediaPreprocessor } from '../ai/media-preprocessor';
import {
  MEDIA_TIMEOUT_MS,
  type MediaProvider,
  MediaProviderError,
  type MediaTokenUsage,
} from '../ai/media-provider';
import { AUDIO_PRICING } from '../ai/pricing';
import { buildSystemPrompt, buildVisionPrompt, formatPhotoNote } from '../ai/prompt-builder';
import type { AvailabilityService } from '../bookings/availability.service';
import type { BookingService } from '../bookings/booking.service';
import { type BookingToolset, createBookingToolset } from '../bookings/booking-tools';
import type { WaitlistService } from '../bookings/waitlist.service';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import { isPriceOrAvailabilityInquiry } from '../engagement/intent';
import { retrieveKnowledge } from '../knowledge/rag-retriever';
import { ensureAiConfig, toAiConfigDto } from '../shared/dto';
import { monthTokensUsed } from '../shared/usage';

/**
 * Shared AI turn engine used by the Live Test Sandbox and the omnichannel
 * (WhatsApp / Instagram) debounce worker: context loading, RAG, prompt,
 * tool-calling LLM call, Vision / STT, TTS, usage rows and Smart Follow-Up.
 *
 * Callers own the transaction boundaries: `loadTurnContext` / `persistUsage`
 * take the caller's short tenant TX; everything else runs strictly outside
 * any DB transaction.
 */

type Tx = Prisma.TransactionClient;

export const TURN_HISTORY_LIMIT = 15;
export const TURN_RAG_TOP_N = 4;
/** Upcoming bookings of the chat contact exposed to booking tools. */
const UPCOMING_BOOKINGS_LIMIT = 5;

const WEEKDAY_NAMES: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** Local "now" for the prompt, e.g. "Saturday, 2026-12-19 17:54" (no UTC for the model). */
export function localNowLabel(instant: Date, timezone: string): string {
  const date = toLocalDate(instant, timezone);
  return `${WEEKDAY_NAMES[weekdayOfLocalDate(date)]}, ${date} ${toLocalTime(instant, timezone)}`;
}
const VOICE_LANGUAGES: readonly string[] = TTS_LANGUAGES;

export interface TurnContext {
  config: AiConfig;
  tenant: { name: string; timezone: string };
  services: CatalogService[];
  /** Prior turns, oldest first (excludes the messages answered by this turn). */
  history: ChatTurn[];
  monthUsed: number;
  afterHours: boolean;
  /** Cheap check so tenants without a ready KB never pay for retrieval. */
  hasReadyKnowledge: boolean;
  contactId: string;
  booking: BookingChatContext;
}

/**
 * Where a turn runs. Sandbox (dashboard Live Test Chat) always keeps full
 * booking for demos; live channels need a connected calendar to book.
 */
export type ChannelBookingMode = { mode: 'sandbox' } | { mode: 'live'; calendarConnected: boolean };

/** Live channel without a connected calendar → Safe Lead-Capture Mode. */
export function isCalendarLeadCaptureMode(channel: ChannelBookingMode): boolean {
  return channel.mode === 'live' && !channel.calendarConnected;
}

export type GenerateResult =
  | { kind: 'llm'; output: LlmGenerateOutput; hits: KnowledgeSearchHit[] }
  | { kind: 'media_fallback'; text: string; detectedLanguage: DetectedLanguage };

/**
 * Uploading one 12 MB file to the provider takes about 75 MB of memory, so five
 * at once would exceed the worker's container limit. Shared by all engines of
 * the process. The worker runs 5 replies, so it never has more than 4 waiting;
 * in the API further sandbox uploads are refused.
 */
const oneMediaAtATime = createSerialRunner({ maxWaiting: 4 });

export interface MediaToUnderstand {
  kind: 'IMAGE' | 'AUDIO';
  /** Called when the file's turn comes, so waiting files take no memory. */
  load: () => Promise<Buffer>;
  mimeType: string;
  filename: string;
}

export interface MediaUnderstanding {
  /** STT transcript or Vision description (persisted on the customer message). */
  summary: string;
  /** Text handed to the LLM. */
  llmText: string;
  /** Text used for price / availability intent detection (follow-up). */
  intentText: string;
  usage: MediaTokenUsage[];
}

export interface VoiceReply {
  storageKey: string;
  mimeType: string;
  audioBuffer: Buffer;
  usage: MediaTokenUsage;
}

export interface AiTurnEngineDeps {
  llmProvider: LlmProvider;
  mediaPreprocessor: MediaPreprocessor;
  mediaProvider: MediaProvider;
  storage: ObjectStorage;
  embeddingProvider: EmbeddingProvider;
  bookingService: BookingService;
  availabilityService: AvailabilityService;
  waitlistService: WaitlistService;
  /** Smart Follow-Up producer (absent → follow-ups are not scheduled). */
  engagement?: EngagementScheduler;
  logger: Logger;
  llmTimeoutMs?: number;
}

/** Marks human-written business replies so the AI honors (not repeats) them after a pause. */
export const STAFF_REPLY_MARKER = '[Staff reply]';

export function toHistory(rows: readonly { senderType: string; body: string }[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const row of rows) {
    if (row.senderType === 'CUSTOMER') turns.push({ role: 'user', content: row.body });
    else if (row.senderType === 'AI') turns.push({ role: 'assistant', content: row.body });
    else if (row.senderType === 'AGENT') {
      turns.push({ role: 'assistant', content: `${STAFF_REPLY_MARKER} ${row.body}` });
    }
  }
  return turns;
}

/** `tenants/{tenantId}/media/{uuid}.{ext}` — server-generated, never client-derived. */
export function buildMediaKey(tenantId: string, ext: string): string {
  return `tenants/${tenantId}/media/${randomUUID()}.${ext}`;
}

export class TokenBudgetExceededError extends Error {
  constructor() {
    super('Monthly AI token budget exhausted');
    this.name = 'TokenBudgetExceededError';
  }
}

/**
 * Loads everything a turn needs inside the caller's tenant TX. Throws
 * `TokenBudgetExceededError` when the monthly budget is used up.
 */
export async function loadTurnContext(
  tx: Tx,
  input: {
    tenantId: string;
    conversationId: string;
    contactId: string;
    now: Date;
    /** Messages answered by this turn (excluded from history). */
    excludeMessageIds?: readonly string[];
  },
): Promise<TurnContext> {
  const { tenantId, conversationId, contactId, now: current } = input;
  const config = toAiConfigDto(await ensureAiConfig(tx, tenantId));
  const monthUsed = await monthTokensUsed(tx, tenantId, current);
  if (monthUsed >= config.monthlyTokenBudget) throw new TokenBudgetExceededError();
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true, timezone: true },
  });
  if (tenant === null) throw new Error('Tenant not found for turn context');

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
            priceStatus: PriceStatusSchema.parse(s.priceStatus),
            currency: s.currency,
          },
        ]
      : [],
  );

  const excluded = input.excludeMessageIds ?? [];
  const recent = await tx.message.findMany({
    where: {
      conversationId,
      ...(excluded.length > 0 && { id: { notIn: [...excluded] } }),
      // The customer never got these: the model must not believe it already answered.
      NOT: { senderType: 'AI', deliveryStatus: { in: ['FAILED', 'QUEUED'] } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: TURN_HISTORY_LIMIT,
    select: { senderType: true, body: true, mediaTranscript: true },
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
      comboGroupId: true,
      service: { select: { name: true } },
      resource: { select: { name: true } },
    },
  });
  const booking: BookingChatContext = {
    bookingMode: config.bookingMode,
    today: toLocalDate(current, tenant.timezone),
    nowLocal: localNowLabel(current, tenant.timezone),
    dateMap: buildLocalDateMap(current, tenant.timezone),
    customerName: contact.displayName,
    upcomingBookings: upcoming.map((b) => ({
      id: b.id,
      serviceName: b.service?.name ?? null,
      resourceName: b.resource.name,
      localDate: toLocalDate(b.startAt, tenant.timezone),
      localTime: toLocalTime(b.startAt, tenant.timezone),
      localEndDate: toLocalDate(b.endAt, tenant.timezone),
      localEndTime: toLocalTime(b.endAt, tenant.timezone),
      bookingMode: b.bookingMode,
      comboGroupId: b.comboGroupId,
    })),
    businessAddress: config.businessAddress,
    googleMapsUrl: config.googleMapsUrl,
  };

  return {
    config,
    tenant,
    services,
    // Voice notes / photos contribute their transcript to the history.
    history: toHistory(
      recent.reverse().map((r) => ({
        senderType: r.senderType,
        body: r.body === '' && r.mediaTranscript !== null ? r.mediaTranscript : r.body,
      })),
    ),
    monthUsed,
    afterHours: isAfterHours(current, tenant.timezone, config.businessHours, {
      is24x7: config.is24x7,
    }),
    hasReadyKnowledge: readySource !== null,
    contactId,
    booking,
  };
}

export function createAiTurnEngine(deps: AiTurnEngineDeps) {
  const { llmProvider, mediaPreprocessor, mediaProvider, storage, embeddingProvider, logger } =
    deps;
  const timeoutMs = deps.llmTimeoutMs ?? LLM_TIMEOUT_MS;

  /**
   * Graceful degradation: a retrieval failure or timeout is logged and the
   * chat continues without knowledge context instead of failing the turn.
   */
  async function retrieveForTurn(
    tenantId: string,
    ctx: TurnContext,
    question: string,
    signal: AbortSignal,
    correlationId: string,
  ): Promise<KnowledgeSearchHit[]> {
    if (!ctx.hasReadyKnowledge) return [];
    try {
      return await retrieveKnowledge(tenantId, question, {
        embeddingProvider,
        topN: TURN_RAG_TOP_N,
        signal,
      });
    } catch (err: unknown) {
      logger.warn(
        { err, correlationId, provider: embeddingProvider.name },
        'knowledge retrieval failed; continuing without KB context',
      );
      return [];
    }
  }

  /** Language the customer most likely wants (typed text, else the tenant's first language). */
  function languageHint(ctx: TurnContext, typed: string): string {
    const fallback = ctx.config.supportedLanguages[0] ?? 'en';
    if (typed.trim() !== '') return languageTagOf(detectLanguage(typed)) ?? fallback;
    return fallback;
  }

  return {
    languageHint,

    /** Booking tools scoped to the conversation's own contact. */
    bookingToolset(input: {
      tenantId: string;
      ctx: TurnContext;
      conversationId: string;
      messageId: string;
      correlationId: string;
      channel: ChannelBookingMode;
    }): BookingToolset {
      return createBookingToolset({
        leadCapture: isCalendarLeadCaptureMode(input.channel),
        tenantId: input.tenantId,
        timezone: input.ctx.tenant.timezone,
        conversationId: input.conversationId,
        messageId: input.messageId,
        contactId: input.ctx.contactId,
        correlationId: input.correlationId,
        bookingService: deps.bookingService,
        availabilityService: deps.availabilityService,
        waitlistService: deps.waitlistService,
      });
    },

    /** Media preprocessing gate + RAG + prompt + LLM call with a hard timeout (no TX). */
    async generate(
      tenantId: string,
      ctx: TurnContext,
      input: { contentType: MessageContentType; body: string },
      correlationId: string,
      tools: BookingToolset,
      options: {
        humanHandoffAvailable?: boolean;
        /** Effective voice delivery (config switch + channel / plan gate) for prompt rules. */
        voiceReplyActive?: boolean;
        /** Live turn without a connected calendar (see `isCalendarLeadCaptureMode`). */
        calendarLeadCaptureMode?: boolean;
      } = {},
    ): Promise<GenerateResult> {
      const signal = AbortSignal.timeout(timeoutMs);
      const media = await mediaPreprocessor.preprocess(
        { contentType: input.contentType, body: input.body },
        { visionEnabled: ctx.config.visionEnabled },
        signal,
      );
      if (media.kind === 'fallback') {
        return {
          kind: 'media_fallback',
          text: media.text,
          detectedLanguage: detectLanguage(input.body),
        };
      }
      const hits = await retrieveForTurn(tenantId, ctx, media.text, signal, correlationId);
      const knowledgeChunks = hits.map((h) => ({
        sourceTitle: h.sourceTitle,
        content: h.content,
        score: h.score,
      }));
      const context = {
        knowledgeChunks,
        businessName: ctx.tenant.name,
        personaName: ctx.config.personaName,
        supportedLanguages: ctx.config.supportedLanguages,
        services: ctx.services,
        timezone: ctx.tenant.timezone,
        businessHours: ctx.config.businessHours,
        is24x7: ctx.config.is24x7,
        isAfterHours: ctx.afterHours,
        fallbackMessage: ctx.config.fallbackMessage,
        booking: ctx.booking,
      };
      const systemPrompt = buildSystemPrompt({
        ...context,
        latestMessageLanguage: detectLanguage(media.text),
        toneOfVoice: ctx.config.toneOfVoice,
        systemPromptOverride: ctx.config.systemPromptOverride,
        ...(options.humanHandoffAvailable === true && { humanHandoffAvailable: true }),
        voiceReplyEnabled: options.voiceReplyActive === true,
        calendarLeadCaptureMode: options.calendarLeadCaptureMode === true,
      });
      const output = await llmProvider.generateReply(
        {
          model: ctx.config.llmModel,
          temperature: ctx.config.temperature,
          maxTokens: ctx.config.maxTokensPerReply,
          systemPrompt,
          history: ctx.history,
          userMessage: media.text,
          context,
          // Tools run outside any DB transaction (each manages its own short TXs).
          tools,
        },
        signal,
      );
      return { kind: 'llm', output, hits };
    },

    /**
     * Vision or STT with a hard timeout (no TX). Provider failures throw
     * `MediaProviderError`; the caller decides how to degrade. One file at a
     * time per process; `load` runs when its turn comes.
     */
    understandMedia(
      ctx: TurnContext,
      media: MediaToUnderstand,
      typed: string,
    ): Promise<MediaUnderstanding> {
      return oneMediaAtATime(async () => {
        const bytes = await media.load();
        const signal = AbortSignal.timeout(MEDIA_TIMEOUT_MS);
        if (media.kind === 'AUDIO') {
          const stt = await mediaProvider.transcribeAudio(
            { audioBuffer: bytes, mimeType: media.mimeType, filename: media.filename },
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
        const catalog = ctx.services.map((svc) => svc.name).slice(0, 40);
        const vision = await mediaProvider.analyzeImage(
          {
            imageBuffer: bytes,
            mimeType: media.mimeType,
            prompt: buildVisionPrompt(catalog, typed),
            languageHint: languageHint(ctx, typed),
          },
          signal,
        );
        const photoNote = formatPhotoNote(vision.description);
        const llmText = typed === '' ? photoNote : `${typed}\n\n${photoNote}`;
        return {
          summary: vision.description,
          llmText,
          // A bare photo is a "how much / can you do this?" inquiry by nature.
          intentText: typed === '' ? 'price of the service in the photo' : typed,
          usage: [vision.tokenUsage],
        };
      });
    },

    /** Optional TTS reply, stored before persistence. Failures degrade to text-only (`null`). */
    async synthesizeVoice(
      tenantId: string,
      ctx: TurnContext,
      replyText: string,
      detected: DetectedLanguage,
      force: boolean,
      correlationId: string,
    ): Promise<VoiceReply | null> {
      // `null` (undetermined Latin-script language): the voice follows the text.
      const language = languageTagOf(detected);
      const wanted =
        force ||
        (ctx.config.voiceReplyEnabled && (language === null || VOICE_LANGUAGES.includes(language)));
      if (!wanted || replyText.trim() === '') return null;
      try {
        const speech = await mediaProvider.synthesizeSpeech(
          { text: replyText, voice: ctx.config.voiceId, language },
          AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        );
        const ext = speech.mimeType === 'audio/wav' ? 'wav' : 'mp3';
        const storageKey = buildMediaKey(tenantId, ext);
        await storage.putObject({
          key: storageKey,
          contentType: speech.mimeType,
          body: speech.audioBuffer,
        });
        return {
          storageKey,
          mimeType: speech.mimeType,
          audioBuffer: speech.audioBuffer,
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
    },

    /** Best-effort Smart Follow-Up scheduling after an unbooked price / availability inquiry. */
    async maybeScheduleFollowUp(input: {
      tenantId: string;
      conversationId: string;
      ctx: TurnContext;
      trigger: { id: string; createdAt: Date };
      customerText: string;
      booked: boolean;
      correlationId: string;
    }): Promise<void> {
      const { engagement } = deps;
      if (engagement === undefined || !input.ctx.config.smartFollowUpEnabled || input.booked) {
        return;
      }
      if (!isPriceOrAvailabilityInquiry(input.customerText)) return;
      try {
        await engagement.scheduleFollowUp(
          {
            tenantId: input.tenantId,
            conversationId: input.conversationId,
            triggerMessageId: input.trigger.id,
            triggerAt: input.trigger.createdAt,
            delayMinutes: input.ctx.config.followUpDelayMinutes,
          },
          input.correlationId,
        );
      } catch (err: unknown) {
        logger.error(
          { err, correlationId: input.correlationId, conversationId: input.conversationId },
          'follow-up scheduling failed',
        );
      }
    },
  };
}

export type AiTurnEngine = ReturnType<typeof createAiTurnEngine>;

/** Persists LLM + media usage rows inside the caller's tenant TX. */
export async function persistUsage(
  tx: Tx,
  input: {
    tenantId: string;
    conversationId: string;
    /** `null`: media usage only. */
    result: GenerateResult | null;
    mediaUsage: readonly MediaTokenUsage[];
    correlationId: string;
  },
): Promise<void> {
  const usageRows = [
    ...(input.result?.kind === 'llm' ? [input.result.output] : []),
    ...input.mediaUsage.map((u) => ({ ...u, latencyMs: 0 })),
  ];
  for (const usage of usageRows) {
    await tx.aiUsageLog.create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        model: usage.model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        estimatedCostUsdMicros: usage.estimatedCostUsdMicros,
        latencyMs: usage.latencyMs,
        correlationId: input.correlationId,
      },
    });
  }
}

export function replyTextOf(result: GenerateResult): string {
  return result.kind === 'llm' ? result.output.text : result.text;
}

export function detectedLanguageOf(result: GenerateResult): DetectedLanguage {
  return result.kind === 'llm' ? result.output.detectedLanguage : result.detectedLanguage;
}
