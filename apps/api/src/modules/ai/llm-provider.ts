import type {
  BusinessHours,
  DetectedLanguage,
  LanguageCode,
  LlmProviderName,
  SupportedCurrency,
} from '@stratosfera/shared';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface CatalogService {
  name: string;
  description: string | null;
  durationMinutes: number;
  priceMinor: number;
  currency: SupportedCurrency;
}

/** A retrieved knowledge-base chunk (untrusted business reference data). */
export interface KnowledgeSnippet {
  sourceTitle: string;
  content: string;
  score: number;
}

/** Structured tenant context (used by deterministic providers; real LLMs read the system prompt). */
export interface LlmTenantContext {
  businessName: string;
  personaName: string;
  supportedLanguages: readonly LanguageCode[];
  services: readonly CatalogService[];
  timezone: string;
  businessHours: BusinessHours;
  isAfterHours: boolean;
  fallbackMessage: string | null;
  /** Hybrid-RAG hits, best first (empty when the KB has nothing relevant). */
  knowledgeChunks: readonly KnowledgeSnippet[];
}

export interface LlmGenerateInput {
  model: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  /** Prior turns, oldest first (excludes `userMessage`). */
  history: readonly ChatTurn[];
  userMessage: string;
  context: LlmTenantContext;
}

export interface LlmGenerateOutput {
  text: string;
  detectedLanguage: DetectedLanguage;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsdMicros: number;
  latencyMs: number;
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
