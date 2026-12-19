import type {
  AiLanguage,
  BookingMode,
  BusinessHours,
  DetectedLanguage,
  LlmProviderName,
  LocalDateMapEntry,
  PriceStatus,
  SupportedCurrency,
} from '@stratosfera/shared';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CatalogService {
  /** Service id — passed to booking tools (never shown to customers). */
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  priceMinor: number;
  /** `UNSET` → never quote `priceMinor`; `FREE` → explicitly free. */
  priceStatus: PriceStatus;
  currency: SupportedCurrency;
}

/** A retrieved knowledge-base chunk (untrusted business reference data). */
export interface KnowledgeSnippet {
  sourceTitle: string;
  content: string;
  score: number;
}

export interface UpcomingBookingSummary {
  id: string;
  serviceName: string | null;
  resourceName: string;
  /** Business-local start / end (tenant timezone); the model never sees UTC. */
  localDate: string;
  localTime: string;
  localEndDate: string;
  localEndTime: string;
  bookingMode: BookingMode;
  /** Set when the booking is one leg of a sequential combo. */
  comboGroupId?: string | null;
}

/** Booking facts for tool-calling turns (only present when booking tools are enabled). */
export interface BookingChatContext {
  bookingMode: BookingMode;
  /** Local calendar date "today" in the tenant timezone (YYYY-MM-DD). */
  today: string;
  /** Local "now" with weekday, e.g. "Saturday, 2026-12-19 17:54" (tenant timezone). */
  nowLocal: string;
  /**
   * Precomputed relative-date table (Today, Tomorrow, In 2 days … with weekday
   * and YYYY-MM-DD) so small models never compute dates themselves.
   */
  dateMap?: readonly LocalDateMapEntry[];
  /** Name already known for this chat contact, if any. */
  customerName: string | null;
  /** This contact's upcoming CONFIRMED bookings (soonest first). */
  upcomingBookings: readonly UpcomingBookingSummary[];
  businessAddress: string | null;
  googleMapsUrl: string | null;
}

/** Structured tenant context (used by deterministic providers; real LLMs read the system prompt). */
export interface LlmTenantContext {
  businessName: string;
  personaName: string;
  supportedLanguages: readonly AiLanguage[];
  services: readonly CatalogService[];
  timezone: string;
  businessHours: BusinessHours;
  /** 24/7 businesses are always open (working hours are bypassed). */
  is24x7?: boolean;
  isAfterHours: boolean;
  fallbackMessage: string | null;
  /** Hybrid-RAG hits, best first (empty when the KB has nothing relevant). */
  knowledgeChunks: readonly KnowledgeSnippet[];
  booking?: BookingChatContext;
}

/** JSON-schema function definition (OpenAI `tools[].function`). */
export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}

export type LlmToolResult =
  | { ok: true; data: Readonly<Record<string, unknown>> }
  | {
      ok: false;
      code: string;
      message: string;
      /** `DUPLICATE_BOOKING` only: the customer's overlapping booking (local times). */
      existingBooking?: Readonly<Record<string, unknown>>;
      /** `CALENDAR_UNAVAILABLE`: switch to Safe Lead-Capture for the rest of the turn. */
      nextStep?: 'lead_capture';
    };

/**
 * Tools the model may call during one turn. `execute` validates raw
 * arguments itself (invalid input → `{ ok: false }`, never a throw) and runs
 * outside any DB transaction.
 */
export interface LlmToolset {
  readonly definitions: readonly LlmToolDefinition[];
  execute(name: string, rawArgs: unknown): Promise<LlmToolResult>;
}

/** Max model ↔ tool round-trips per turn. */
export const MAX_TOOL_ROUNDS = 3;

export interface LlmGenerateInput {
  model: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  /** Prior turns, oldest first (excludes `userMessage`). */
  history: readonly ChatTurn[];
  userMessage: string;
  context: LlmTenantContext;
  tools?: LlmToolset;
}

export interface LlmGenerateOutput {
  text: string;
  detectedLanguage: DetectedLanguage;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsdMicros: number;
  latencyMs: number;
  /** Number of tool round-trips the turn used (0 when no tool was called). */
  toolRounds: number;
}

export interface LlmProvider {
  readonly name: Exclude<LlmProviderName, 'none'>;
  generateReply(input: LlmGenerateInput, signal: AbortSignal): Promise<LlmGenerateOutput>;
}

export type LlmProviderErrorKind =
  'timeout' | 'aborted' | 'network' | 'rate_limited' | 'http_error' | 'invalid_response';

/** Typed provider failure; `message` is internal (logged), never returned to clients. */
export class LlmProviderError extends Error {
  readonly kind: LlmProviderErrorKind;
  readonly httpStatus: number | undefined;

  constructor(
    kind: LlmProviderErrorKind,
    message: string,
    options: { cause?: unknown; httpStatus?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'LlmProviderError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
  }
}

export const LLM_TIMEOUT_MS = 20_000;
