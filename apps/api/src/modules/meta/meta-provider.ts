import type { MetaChannelType, MetaInboundMedia, MetaProviderMode } from '@stratosfera/shared';

/** Hard ceiling for any single Graph API call (send, exchange, media download). */
export const META_HTTP_TIMEOUT_MS = 15_000;

/** Stable log field for alerting: a message may or may not have reached the customer. */
export const AMBIGUOUS_SEND_ALERT = 'ambiguous_send';

export type MetaProviderErrorKind =
  | 'timeout'
  | 'network'
  | 'auth'
  | 'rate_limited'
  | 'outside_window'
  | 'invalid_request'
  | 'invalid_response'
  | 'blocked_media_url'
  | 'media_too_large'
  | 'http';

/**
 * Typed Graph failure. Carries only the HTTP status, Meta's numeric error
 * code and a coarse kind — never access tokens, phone numbers or message text.
 */
export class MetaProviderError extends Error {
  readonly kind: MetaProviderErrorKind;
  readonly httpStatus: number | null;
  readonly metaCode: number | null;
  /**
   * Meta did not accept the request, so sending it again cannot duplicate a
   * message. Always true for an explicit rejection (4xx, 429). A timeout, a
   * broken connection or a 5xx only counts when the provider can tell: the
   * connection was never made, or the 5xx carried Meta's own error object.
   */
  readonly notAccepted: boolean;

  constructor(
    kind: MetaProviderErrorKind,
    message: string,
    options: {
      httpStatus?: number | null;
      metaCode?: number | null;
      notAccepted?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MetaProviderError';
    this.kind = kind;
    this.httpStatus = options.httpStatus ?? null;
    this.metaCode = options.metaCode ?? null;
    this.notAccepted =
      options.notAccepted ??
      (kind === 'auth' ||
        kind === 'rate_limited' ||
        kind === 'outside_window' ||
        kind === 'invalid_request');
  }

  /** 5xx, 429, timeouts and network failures are worth a BullMQ retry. */
  get retryable(): boolean {
    return (
      this.kind === 'timeout' ||
      this.kind === 'network' ||
      this.kind === 'rate_limited' ||
      (this.kind === 'http' && (this.httpStatus ?? 0) >= 500)
    );
  }

  /** Log-safe projection (no message text, no ids). */
  toLog(): {
    name: string;
    kind: MetaProviderErrorKind;
    httpStatus: number | null;
    metaCode: number | null;
  } {
    return {
      name: this.name,
      kind: this.kind,
      httpStatus: this.httpStatus,
      metaCode: this.metaCode,
    };
  }
}

export interface ExchangeCodeInput {
  code: string;
  redirectUri?: string;
  /** WhatsApp Embedded Signup session info (from the SDK message event). */
  wabaId?: string;
  phoneNumberId?: string;
}

export interface ExchangeCodeResult {
  accessToken: string;
  expiresAt: Date | null;
  wabaId?: string;
  phoneNumberId?: string;
  displayPhoneNumber?: string;
  igAccountId?: string;
  displayName?: string;
}

export interface InstagramAccount {
  igAccountId: string;
  /** Page access token used for the Messenger Platform Instagram API. */
  accessToken: string;
  displayName: string | null;
}

export interface VerifyWhatsAppNumberInput {
  wabaId: string;
  phoneNumberId: string;
  accessToken: string;
}

export interface VerifyInstagramAccountInput {
  igAccountId: string;
  /** Page access token. */
  accessToken: string;
  /** When given, the token must also belong to this Facebook Page. */
  pageId?: string;
}

export interface SendTextInput {
  channelType: MetaChannelType;
  /** WhatsApp phone number id or Instagram business account id. */
  accountId: string;
  accessToken: string;
  /** WhatsApp `wa_id` or Instagram-scoped user id. */
  recipientId: string;
  text: string;
}

export interface SendAudioInput {
  channelType: MetaChannelType;
  accountId: string;
  accessToken: string;
  recipientId: string;
  audioBuffer: Buffer;
  mimeType: string;
}

export interface SendTemplateInput {
  phoneNumberId: string;
  accessToken: string;
  recipientId: string;
  templateName: string;
  languageCode: string;
  bodyParams: readonly string[];
}

export interface DownloadMediaInput {
  media: MetaInboundMedia;
  accessToken: string;
  maxBytes: number;
}

export interface SentMessage {
  externalMessageId: string;
}

/**
 * Pluggable Meta Graph boundary (WhatsApp Cloud API + Instagram Messaging).
 * Every call runs strictly OUTSIDE any DB transaction.
 */
export interface MetaProvider {
  readonly mode: MetaProviderMode;
  exchangeEmbeddedSignupCode(
    input: ExchangeCodeInput,
    signal: AbortSignal,
  ): Promise<ExchangeCodeResult>;
  resolveInstagramAccount(userAccessToken: string, signal: AbortSignal): Promise<InstagramAccount>;
  /** Rejects with `invalid_request` unless the token can manage a WABA that lists the number. */
  verifyWhatsAppNumber(input: VerifyWhatsAppNumberInput, signal: AbortSignal): Promise<void>;
  /** Rejects with `invalid_request` unless the token's own Page is linked to the account. */
  verifyInstagramAccount(input: VerifyInstagramAccountInput, signal: AbortSignal): Promise<void>;
  subscribeWabaWebhooks(
    input: { wabaId: string; accessToken: string },
    signal: AbortSignal,
  ): Promise<void>;
  sendTextMessage(input: SendTextInput, signal: AbortSignal): Promise<SentMessage>;
  sendAudioMessage(input: SendAudioInput, signal: AbortSignal): Promise<SentMessage>;
  sendWhatsAppTemplate(input: SendTemplateInput, signal: AbortSignal): Promise<SentMessage>;
  downloadMedia(
    input: DownloadMediaInput,
    signal: AbortSignal,
  ): Promise<{ buffer: Buffer; mimeType: string }>;
}
