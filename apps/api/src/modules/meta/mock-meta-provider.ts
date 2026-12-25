import { randomUUID } from 'node:crypto';
import type { MetaChannelType } from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { buildChimeWav } from '../ai/mock-media-provider';
import {
  type DownloadMediaInput,
  type ExchangeCodeInput,
  type ExchangeCodeResult,
  type InstagramAccount,
  type MetaProvider,
  MetaProviderError,
  type SendAudioInput,
  type SendTemplateInput,
  type SendTextInput,
  type SentMessage,
  type VerifyInstagramAccountInput,
  type VerifyWhatsAppNumberInput,
} from './meta-provider';

export interface MockSentMessage {
  kind: 'text' | 'audio' | 'template';
  channelType: MetaChannelType;
  accountId: string;
  recipientId: string;
  text: string | null;
  templateName: string | null;
  languageCode: string | null;
  bodyParams: readonly string[];
  externalMessageId: string;
  at: Date;
}

/** 1×1 transparent PNG (valid magic bytes for the media sniffer). */
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Media ids the demo simulator uses; anything containing `audio` is a voice note. */
export const MOCK_IMAGE_MEDIA_ID = 'mock-media-image';
export const MOCK_AUDIO_MEDIA_ID = 'mock-media-audio';

/**
 * Deterministic in-memory Meta sink for tests and keyless local demos.
 * Message ids are `wamid.mock-<instance>-<seq>` / `igmid.mock-<instance>-<seq>`:
 * deterministic within one process, and the instance tag keeps the API and
 * worker processes from minting the same id (messages are unique per tenant).
 */
export class MockMetaProvider implements MetaProvider {
  readonly mode = 'mock' as const;
  readonly sentMessages: MockSentMessage[] = [];
  readonly subscribedWabas: string[] = [];
  private seq = 0;
  private readonly instance: string;
  /** Next send fails with this error (tests: retry paths). */
  failNextSendWith: MetaProviderError | null = null;
  /** Next WABA subscription fails with this error (tests: reservation cleanup). */
  failNextSubscribeWith: Error | null = null;
  /** Account ids whose ownership check fails (tests: foreign accounts). */
  readonly foreignAccountIds = new Set<string>();

  constructor(options: { instance?: string; logger?: Logger } = {}) {
    this.instance = options.instance ?? randomUUID().slice(0, 8);
    this.logger = options.logger ?? null;
  }

  private readonly logger: Logger | null;

  private nextId(channelType: MetaChannelType): string {
    this.seq += 1;
    const prefix = channelType === 'WHATSAPP' ? 'wamid' : 'igmid';
    return `${prefix}.mock-${this.instance}-${String(this.seq)}`;
  }

  private record(entry: Omit<MockSentMessage, 'externalMessageId' | 'at'>): SentMessage {
    const failure = this.failNextSendWith;
    if (failure !== null) {
      this.failNextSendWith = null;
      throw failure;
    }
    const externalMessageId = this.nextId(entry.channelType);
    this.sentMessages.push({ ...entry, externalMessageId, at: new Date() });
    // Ids only: never the recipient or the text.
    this.logger?.info(
      { provider: 'mock', kind: entry.kind, channel: entry.channelType, externalMessageId },
      'mock meta message sent',
    );
    return { externalMessageId };
  }

  exchangeEmbeddedSignupCode(input: ExchangeCodeInput): Promise<ExchangeCodeResult> {
    return Promise.resolve({
      accessToken: `mock-access-token-${input.code.slice(0, 16)}-0123456789`,
      expiresAt: null,
      wabaId: input.wabaId ?? '100000000000001',
      phoneNumberId: input.phoneNumberId ?? '200000000000001',
      displayPhoneNumber: '+374 10 000000',
      displayName: 'Demo Business',
    });
  }

  resolveInstagramAccount(userAccessToken: string): Promise<InstagramAccount> {
    return Promise.resolve({
      igAccountId: '17841400000000001',
      accessToken: `${userAccessToken}-page`,
      displayName: 'demo.business',
    });
  }

  private verifyOwned(accountId: string): Promise<void> {
    return this.foreignAccountIds.has(accountId)
      ? Promise.reject(new MetaProviderError('invalid_request', 'Not the account of this token'))
      : Promise.resolve();
  }

  verifyWhatsAppNumber(input: VerifyWhatsAppNumberInput): Promise<void> {
    return this.verifyOwned(input.phoneNumberId);
  }

  verifyInstagramAccount(input: VerifyInstagramAccountInput): Promise<void> {
    return this.verifyOwned(input.igAccountId);
  }

  subscribeWabaWebhooks(input: { wabaId: string }): Promise<void> {
    const failure = this.failNextSubscribeWith;
    if (failure !== null) {
      this.failNextSubscribeWith = null;
      return Promise.reject(failure);
    }
    this.subscribedWabas.push(input.wabaId);
    return Promise.resolve();
  }

  sendTextMessage(input: SendTextInput): Promise<SentMessage> {
    try {
      return Promise.resolve(
        this.record({
          kind: 'text',
          channelType: input.channelType,
          accountId: input.accountId,
          recipientId: input.recipientId,
          text: input.text,
          templateName: null,
          languageCode: null,
          bodyParams: [],
        }),
      );
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error('mock send failed'));
    }
  }

  sendAudioMessage(input: SendAudioInput): Promise<SentMessage> {
    if (input.channelType !== 'WHATSAPP') {
      return Promise.reject(
        new MetaProviderError('invalid_request', 'Voice replies are supported on WhatsApp only'),
      );
    }
    try {
      return Promise.resolve(
        this.record({
          kind: 'audio',
          channelType: input.channelType,
          accountId: input.accountId,
          recipientId: input.recipientId,
          text: null,
          templateName: null,
          languageCode: null,
          bodyParams: [],
        }),
      );
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error('mock send failed'));
    }
  }

  sendWhatsAppTemplate(input: SendTemplateInput): Promise<SentMessage> {
    try {
      return Promise.resolve(
        this.record({
          kind: 'template',
          channelType: 'WHATSAPP',
          accountId: input.phoneNumberId,
          recipientId: input.recipientId,
          text: null,
          templateName: input.templateName,
          languageCode: input.languageCode,
          bodyParams: [...input.bodyParams],
        }),
      );
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error('mock send failed'));
    }
  }

  downloadMedia(input: DownloadMediaInput): Promise<{ buffer: Buffer; mimeType: string }> {
    const ref = input.media.source === 'id' ? input.media.mediaId : input.media.url;
    const audio = ref.includes('audio');
    const buffer = audio ? buildChimeWav(1) : SAMPLE_PNG;
    if (buffer.byteLength > input.maxBytes) {
      return Promise.reject(
        new MetaProviderError('media_too_large', 'Media exceeds the size limit'),
      );
    }
    return Promise.resolve({ buffer, mimeType: audio ? 'audio/wav' : 'image/png' });
  }
}
