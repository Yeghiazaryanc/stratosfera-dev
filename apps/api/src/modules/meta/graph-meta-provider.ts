import { Blob } from 'node:buffer';
import { Agent, type Dispatcher, FormData, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { ObjectTooLargeError, readBounded } from '../../lib/storage/object-storage';
import {
  type FetchResponseLike,
  type ResolveFn,
  UrlImportError,
  assertSafeUrl,
  createGuardedLookup,
  defaultResolve,
  resolvePublicAddresses,
} from '../knowledge/url-fetcher';
import {
  type DownloadMediaInput,
  type ExchangeCodeInput,
  type ExchangeCodeResult,
  type InstagramAccount,
  META_HTTP_TIMEOUT_MS,
  type MetaProvider,
  MetaProviderError,
  type SendAudioInput,
  type SendTemplateInput,
  type SendTextInput,
  type SentMessage,
  type VerifyInstagramAccountInput,
  type VerifyWhatsAppNumberInput,
} from './meta-provider';

/** Request init the Graph provider uses (undici `fetch` or a test fake). */
export interface MetaFetchInit {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string | FormData;
  signal: AbortSignal;
  redirect: 'manual';
  dispatcher?: Dispatcher;
}

export type MetaFetchFn = (url: string, init: MetaFetchInit) => Promise<FetchResponseLike>;

const defaultFetch: MetaFetchFn = async (url, init) => {
  const res = await undiciFetch(url, init);
  const { body } = res;
  return {
    status: res.status,
    headers: res.headers,
    body,
    cancel: () => (body === null ? Promise.resolve() : body.cancel()),
  };
};

/** Hosts Meta serves inbound media from (WhatsApp lookaside, Instagram CDN). */
export const META_MEDIA_HOST_SUFFIXES = [
  'fbsbx.com',
  'fbcdn.net',
  'cdninstagram.com',
  'whatsapp.net',
] as const;

const GRAPH_JSON_MAX_BYTES = 1024 * 1024;

export function isAllowedMetaMediaHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, '');
  return META_MEDIA_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

// ---------------------------------------------------------------------------
// Response schemas (strict: anything unexpected is `invalid_response`)
// ---------------------------------------------------------------------------

const GraphErrorSchema = z.object({
  error: z.object({
    code: z.number().int().optional(),
    error_subcode: z.number().int().optional(),
  }),
});
const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
});
const PhoneNumberSchema = z.object({
  display_phone_number: z.string().optional(),
  verified_name: z.string().optional(),
});
const WabaPhoneNumbersSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1) })),
  paging: z
    .object({
      cursors: z.object({ after: z.string().min(1).optional() }).optional(),
      next: z.string().optional(),
    })
    .optional(),
});
/** 100 numbers per page: far beyond what one business account can hold. */
const WABA_PHONE_NUMBERS_MAX_PAGES = 5;
const TokenPageSchema = z.object({
  id: z.string().min(1),
  instagram_business_account: z.object({ id: z.string().min(1) }).optional(),
});
const SuccessSchema = z.object({ success: z.boolean() });
const WhatsAppSendSchema = z.object({
  messages: z.array(z.object({ id: z.string().min(1) })).min(1),
});
const InstagramSendSchema = z.object({ message_id: z.string().min(1) });
const MediaUploadSchema = z.object({ id: z.string().min(1) });
const MediaInfoSchema = z.object({ url: z.string().min(1), mime_type: z.string().min(1) });
const AccountsSchema = z.object({
  data: z.array(
    z.object({
      access_token: z.string().min(1).optional(),
      name: z.string().optional(),
      instagram_business_account: z
        .object({ id: z.string().min(1), username: z.string().optional() })
        .optional(),
    }),
  ),
});

function mapGraphError(status: number, payload: unknown, op: string): MetaProviderError {
  const parsed = GraphErrorSchema.safeParse(payload);
  const metaCode = parsed.success ? (parsed.data.error.code ?? null) : null;
  const options = { httpStatus: status, metaCode };
  // Meta's own error text may echo identifiers: never forwarded.
  const message = `Meta Graph ${op} failed`;
  if (metaCode === 190 || status === 401) return new MetaProviderError('auth', message, options);
  if (status === 429 || metaCode === 4 || metaCode === 80007 || metaCode === 130429) {
    return new MetaProviderError('rate_limited', message, options);
  }
  if (metaCode === 131047) return new MetaProviderError('outside_window', message, options);
  if (status >= 400 && status < 500)
    return new MetaProviderError('invalid_request', message, options);
  // A bare 5xx may come from a gateway that had already forwarded the request.
  return new MetaProviderError('http', message, { ...options, notAccepted: parsed.success });
}

/** Failures that happen before a connection exists, so nothing was sent. */
const PRE_CONNECT_CODES: readonly unknown[] = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
];

function isPreConnectFailure(err: unknown): boolean {
  // undici wraps the socket error: `TypeError: fetch failed` with a `cause`.
  const cause: unknown = err instanceof Error ? err.cause : undefined;
  if (typeof cause !== 'object' || cause === null) return false;
  if ('code' in cause && PRE_CONNECT_CODES.includes(cause.code)) return true;
  return 'syscall' in cause && cause.syscall === 'connect';
}

function isTimeout(err: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
  );
}

async function discard(res: FetchResponseLike): Promise<void> {
  if (res.cancel === undefined) return;
  try {
    await res.cancel();
  } catch (err: unknown) {
    // An already-closed / aborted stream is expected here; nothing else is swallowed.
    if (!(err instanceof TypeError) && !(err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
  }
}

export interface GraphMetaProviderOptions {
  appId: string;
  appSecret: string;
  graphApiVersion: string;
  fetchFn?: MetaFetchFn;
  resolve?: ResolveFn;
  timeoutMs?: number;
  baseUrl?: string;
}

export class GraphMetaProvider implements MetaProvider {
  readonly mode = 'graph' as const;
  private readonly fetchFn: MetaFetchFn;
  private readonly resolve: ResolveFn;
  private readonly timeoutMs: number;
  private readonly base: string;

  constructor(private readonly options: GraphMetaProviderOptions) {
    this.fetchFn = options.fetchFn ?? defaultFetch;
    this.resolve = options.resolve ?? defaultResolve;
    this.timeoutMs = options.timeoutMs ?? META_HTTP_TIMEOUT_MS;
    this.base = `${(options.baseUrl ?? 'https://graph.facebook.com').replace(/\/+$/u, '')}/${options.graphApiVersion}`;
  }

  private signal(outer: AbortSignal): AbortSignal {
    return AbortSignal.any([outer, AbortSignal.timeout(this.timeoutMs)]);
  }

  /** One Graph JSON call; the response is parsed with `schema`. */
  private async graph<T>(
    op: string,
    path: string,
    schema: z.ZodType<T>,
    init: { method: 'GET' | 'POST'; accessToken?: string; json?: unknown; form?: FormData },
    outer: AbortSignal,
  ): Promise<T> {
    const signal = this.signal(outer);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.accessToken !== undefined) headers.authorization = `Bearer ${init.accessToken}`;
    let body: string | FormData | undefined;
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    } else if (init.form !== undefined) {
      body = init.form;
    }
    let res: FetchResponseLike;
    try {
      res = await this.fetchFn(`${this.base}${path}`, {
        method: init.method,
        headers,
        signal,
        redirect: 'manual',
        ...(body !== undefined && { body }),
      });
    } catch (err: unknown) {
      // The cause is dropped on purpose: undici errors may embed the request URL.
      if (isTimeout(err, signal))
        throw new MetaProviderError('timeout', `Meta Graph ${op} timed out`);
      throw new MetaProviderError('network', `Meta Graph ${op} network error`, {
        notAccepted: isPreConnectFailure(err),
      });
    }
    let payload: unknown = null;
    if (res.body !== null) {
      try {
        const raw = await readBounded(res.body, GRAPH_JSON_MAX_BYTES);
        payload = raw.byteLength === 0 ? null : JSON.parse(raw.toString('utf8'));
      } catch (err: unknown) {
        await discard(res);
        if (isTimeout(err, signal))
          throw new MetaProviderError('timeout', `Meta Graph ${op} timed out`);
        throw new MetaProviderError(
          'invalid_response',
          `Meta Graph ${op} returned an unreadable body`,
          {
            httpStatus: res.status,
          },
        );
      }
    }
    if (res.status < 200 || res.status >= 300) throw mapGraphError(res.status, payload, op);
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new MetaProviderError(
        'invalid_response',
        `Meta Graph ${op} returned an unexpected shape`,
        {
          httpStatus: res.status,
        },
      );
    }
    return parsed.data;
  }

  private exchangeQuery(params: Record<string, string>): string {
    const query = new URLSearchParams({
      client_id: this.options.appId,
      client_secret: this.options.appSecret,
      ...params,
    });
    return `/oauth/access_token?${query.toString()}`;
  }

  async exchangeEmbeddedSignupCode(
    input: ExchangeCodeInput,
    signal: AbortSignal,
  ): Promise<ExchangeCodeResult> {
    const token = await this.graph(
      'code exchange',
      this.exchangeQuery({
        code: input.code,
        ...(input.redirectUri !== undefined && { redirect_uri: input.redirectUri }),
      }),
      TokenResponseSchema,
      { method: 'GET' },
      signal,
    );
    const result: ExchangeCodeResult = {
      accessToken: token.access_token,
      expiresAt:
        token.expires_in === undefined ? null : new Date(Date.now() + token.expires_in * 1000),
      ...(input.wabaId !== undefined && { wabaId: input.wabaId }),
      ...(input.phoneNumberId !== undefined && { phoneNumberId: input.phoneNumberId }),
    };
    if (input.phoneNumberId !== undefined) {
      const phone = await this.graph(
        'phone number lookup',
        `/${encodeURIComponent(input.phoneNumberId)}?fields=display_phone_number,verified_name`,
        PhoneNumberSchema,
        { method: 'GET', accessToken: token.access_token },
        signal,
      );
      if (phone.display_phone_number !== undefined) {
        result.displayPhoneNumber = phone.display_phone_number;
      }
      if (phone.verified_name !== undefined) result.displayName = phone.verified_name;
    }
    return result;
  }

  async resolveInstagramAccount(
    userAccessToken: string,
    signal: AbortSignal,
  ): Promise<InstagramAccount> {
    // Long-lived user token → non-expiring Page token for the Instagram Messaging API.
    const longLived = await this.graph(
      'token extension',
      this.exchangeQuery({ grant_type: 'fb_exchange_token', fb_exchange_token: userAccessToken }),
      TokenResponseSchema,
      { method: 'GET' },
      signal,
    );
    const accounts = await this.graph(
      'account lookup',
      '/me/accounts?fields=name,access_token,instagram_business_account{id,username}',
      AccountsSchema,
      { method: 'GET', accessToken: longLived.access_token },
      signal,
    );
    const page = accounts.data.find(
      (p) => p.instagram_business_account !== undefined && p.access_token !== undefined,
    );
    if (page?.instagram_business_account === undefined || page.access_token === undefined) {
      throw new MetaProviderError(
        'invalid_request',
        'No Facebook Page with a linked Instagram professional account was found',
      );
    }
    return {
      igAccountId: page.instagram_business_account.id,
      accessToken: page.access_token,
      displayName: page.instagram_business_account.username ?? page.name ?? null,
    };
  }

  async verifyWhatsAppNumber(input: VerifyWhatsAppNumberInput, signal: AbortSignal): Promise<void> {
    let after: string | undefined;
    for (let page = 0; page < WABA_PHONE_NUMBERS_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        fields: 'id',
        limit: '100',
        ...(after !== undefined && { after }),
      });
      const numbers = await this.graph(
        'phone number ownership check',
        `/${encodeURIComponent(input.wabaId)}/phone_numbers?${query.toString()}`,
        WabaPhoneNumbersSchema,
        { method: 'GET', accessToken: input.accessToken },
        signal,
      );
      if (numbers.data.some((n) => n.id === input.phoneNumberId)) return;
      after = numbers.paging?.next === undefined ? undefined : numbers.paging.cursors?.after;
      if (after === undefined) break;
    }
    throw new MetaProviderError(
      'invalid_request',
      'The phone number does not belong to this WhatsApp Business Account',
    );
  }

  async verifyInstagramAccount(
    input: VerifyInstagramAccountInput,
    signal: AbortSignal,
  ): Promise<void> {
    // `/me` is the Page the token was issued for, so it cannot name someone else's.
    const page = await this.graph(
      'instagram ownership check',
      '/me?fields=id,instagram_business_account',
      TokenPageSchema,
      { method: 'GET', accessToken: input.accessToken },
      signal,
    );
    if (
      page.instagram_business_account?.id !== input.igAccountId ||
      (input.pageId !== undefined && page.id !== input.pageId)
    ) {
      throw new MetaProviderError(
        'invalid_request',
        'The access token does not belong to this Instagram account',
      );
    }
  }

  async subscribeWabaWebhooks(
    input: { wabaId: string; accessToken: string },
    signal: AbortSignal,
  ): Promise<void> {
    const res = await this.graph(
      'webhook subscription',
      `/${encodeURIComponent(input.wabaId)}/subscribed_apps`,
      SuccessSchema,
      { method: 'POST', accessToken: input.accessToken },
      signal,
    );
    if (!res.success) {
      throw new MetaProviderError(
        'invalid_response',
        'Meta Graph webhook subscription was refused',
      );
    }
  }

  async sendTextMessage(input: SendTextInput, signal: AbortSignal): Promise<SentMessage> {
    if (input.channelType === 'WHATSAPP') {
      const res = await this.graph(
        'whatsapp send',
        `/${encodeURIComponent(input.accountId)}/messages`,
        WhatsAppSendSchema,
        {
          method: 'POST',
          accessToken: input.accessToken,
          json: {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: input.recipientId,
            type: 'text',
            text: { body: input.text, preview_url: false },
          },
        },
        signal,
      );
      return { externalMessageId: res.messages[0]?.id ?? '' };
    }
    const res = await this.graph(
      'instagram send',
      '/me/messages',
      InstagramSendSchema,
      {
        method: 'POST',
        accessToken: input.accessToken,
        json: { recipient: { id: input.recipientId }, message: { text: input.text } },
      },
      signal,
    );
    return { externalMessageId: res.message_id };
  }

  async sendAudioMessage(input: SendAudioInput, signal: AbortSignal): Promise<SentMessage> {
    if (input.channelType !== 'WHATSAPP') {
      // Instagram audio attachments need a public URL; voice replies stay WhatsApp-only.
      throw new MetaProviderError(
        'invalid_request',
        'Voice replies are supported on WhatsApp only',
      );
    }
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', input.mimeType);
    form.append(
      'file',
      new Blob([new Uint8Array(input.audioBuffer)], { type: input.mimeType }),
      input.mimeType === 'audio/ogg' ? 'voice.ogg' : 'voice.mp3',
    );
    const uploaded = await this.graph(
      'media upload',
      `/${encodeURIComponent(input.accountId)}/media`,
      MediaUploadSchema,
      { method: 'POST', accessToken: input.accessToken, form },
      signal,
    );
    const res = await this.graph(
      'whatsapp audio send',
      `/${encodeURIComponent(input.accountId)}/messages`,
      WhatsAppSendSchema,
      {
        method: 'POST',
        accessToken: input.accessToken,
        json: {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: input.recipientId,
          type: 'audio',
          audio: { id: uploaded.id },
        },
      },
      signal,
    );
    return { externalMessageId: res.messages[0]?.id ?? '' };
  }

  async sendWhatsAppTemplate(input: SendTemplateInput, signal: AbortSignal): Promise<SentMessage> {
    const res = await this.graph(
      'whatsapp template send',
      `/${encodeURIComponent(input.phoneNumberId)}/messages`,
      WhatsAppSendSchema,
      {
        method: 'POST',
        accessToken: input.accessToken,
        json: {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: input.recipientId,
          type: 'template',
          template: {
            name: input.templateName,
            language: { code: input.languageCode },
            components: [
              {
                type: 'body',
                parameters: input.bodyParams.map((text) => ({ type: 'text', text })),
              },
            ],
          },
        },
      },
      signal,
    );
    return { externalMessageId: res.messages[0]?.id ?? '' };
  }

  async downloadMedia(
    input: DownloadMediaInput,
    signal: AbortSignal,
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    if (input.media.source === 'id') {
      const info = await this.graph(
        'media lookup',
        `/${encodeURIComponent(input.media.mediaId)}`,
        MediaInfoSchema,
        { method: 'GET', accessToken: input.accessToken },
        signal,
      );
      // WhatsApp lookaside URLs require the bearer token.
      const buffer = await this.fetchMediaBytes(
        info.url,
        input.accessToken,
        input.maxBytes,
        signal,
      );
      return { buffer, mimeType: info.mime_type.split(';')[0]?.trim().toLowerCase() ?? '' };
    }
    // Instagram attachment URLs are pre-signed: never send our token to them.
    const buffer = await this.fetchMediaBytes(input.media.url, null, input.maxBytes, signal);
    return { buffer, mimeType: '' };
  }

  /**
   * SSRF-safe media fetch (same layers as `url-fetcher.ts`): Meta CDN host
   * allow-list → URL rules → preflight DNS → connect-time guarded lookup via a
   * dedicated undici Agent → `redirect: 'manual'` (3xx is permanent) →
   * declared + streamed byte ceiling → agent destroyed in `finally`.
   */
  private async fetchMediaBytes(
    rawUrl: string,
    accessToken: string | null,
    maxBytes: number,
    outer: AbortSignal,
  ): Promise<Buffer> {
    let url: URL;
    try {
      url = assertSafeUrl(rawUrl);
      if (url.protocol !== 'https:' || !isAllowedMetaMediaHost(url.hostname)) {
        throw new UrlImportError('BLOCKED_DESTINATION');
      }
      await resolvePublicAddresses(url.hostname, this.resolve);
    } catch (err: unknown) {
      if (err instanceof UrlImportError) {
        throw new MetaProviderError(
          'blocked_media_url',
          'Media URL is not an allowed Meta CDN address',
        );
      }
      throw err;
    }
    const agent = new Agent({
      connect: { lookup: createGuardedLookup(this.resolve), timeout: this.timeoutMs },
      connections: 1,
      pipelining: 0,
    });
    const signal = this.signal(outer);
    let res: FetchResponseLike | null = null;
    try {
      res = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          accept: 'image/*,audio/*',
          ...(accessToken !== null && { authorization: `Bearer ${accessToken}` }),
        },
        signal,
        redirect: 'manual',
        dispatcher: agent,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new MetaProviderError('blocked_media_url', 'Media download redirected', {
          httpStatus: res.status,
        });
      }
      if (res.status < 200 || res.status >= 300) {
        throw new MetaProviderError(res.status === 401 ? 'auth' : 'http', 'Media download failed', {
          httpStatus: res.status,
        });
      }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new MetaProviderError('media_too_large', 'Media exceeds the size limit');
      }
      if (res.body === null) throw new MetaProviderError('invalid_response', 'Media body missing');
      const bytes = await readBounded(res.body, maxBytes);
      res = null; // fully consumed
      return bytes;
    } catch (err: unknown) {
      if (err instanceof MetaProviderError) throw err;
      if (err instanceof ObjectTooLargeError) {
        throw new MetaProviderError('media_too_large', 'Media exceeds the size limit');
      }
      if (isTimeout(err, signal))
        throw new MetaProviderError('timeout', 'Media download timed out');
      throw new MetaProviderError('network', 'Media download network error');
    } finally {
      if (res !== null) await discard(res);
      // destroy (not close): never wait on an unconsumed body.
      await agent.destroy();
    }
  }
}
