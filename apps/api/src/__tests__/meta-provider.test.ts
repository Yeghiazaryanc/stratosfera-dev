import { describe, expect, it } from 'vitest';
import type { FetchResponseLike, ResolveFn } from '../modules/knowledge/url-fetcher';
import {
  GraphMetaProvider,
  type MetaFetchFn,
  type MetaFetchInit,
  isAllowedMetaMediaHost,
} from '../modules/meta/graph-meta-provider';
import { MetaProviderError } from '../modules/meta/meta-provider';
import { chooseOutboundRoute, templateLanguageCode } from '../modules/meta/meta-outbound';

const TOKEN = 'EAAG-secret-access-token';
const PHONE = '37499000001';

interface Captured {
  url: string;
  init: MetaFetchInit;
}

function jsonBody(call: Captured | undefined): unknown {
  const body = call?.init.body;
  if (typeof body !== 'string') throw new Error('expected a JSON string body');
  return JSON.parse(body);
}

function jsonResponse(status: number, payload: unknown): FetchResponseLike {
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: ReadableStream.from([new Uint8Array(Buffer.from(JSON.stringify(payload), 'utf8'))]),
  };
}

function bytesResponse(
  status: number,
  bytes: Buffer,
  headers: Record<string, string> = {},
): FetchResponseLike {
  return {
    status,
    headers: new Headers(headers),
    body: ReadableStream.from([new Uint8Array(bytes)]),
  };
}

const publicResolve: ResolveFn = () => Promise.resolve([{ address: '157.240.1.1', family: 4 }]);

function provider(
  handler: (url: string, init: MetaFetchInit) => FetchResponseLike | Promise<FetchResponseLike>,
  resolve: ResolveFn = publicResolve,
) {
  const calls: Captured[] = [];
  const fetchFn: MetaFetchFn = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  const graph = new GraphMetaProvider({
    appId: 'app-1',
    appSecret: 'app-secret-1',
    graphApiVersion: 'v22.0',
    fetchFn,
    resolve,
    timeoutMs: 2_000,
  });
  return { graph, calls };
}

const signal = () => AbortSignal.timeout(5_000);

async function expectMetaError(promise: Promise<unknown>): Promise<MetaProviderError> {
  try {
    await promise;
  } catch (err: unknown) {
    if (err instanceof MetaProviderError) return err;
    throw err;
  }
  throw new Error('expected a MetaProviderError');
}

describe('GraphMetaProvider sends', () => {
  it('sends WhatsApp text to /{phone_number_id}/messages with a bearer token', async () => {
    const { graph, calls } = provider(() => jsonResponse(200, { messages: [{ id: 'wamid.ok' }] }));
    const sent = await graph.sendTextMessage(
      {
        channelType: 'WHATSAPP',
        accountId: 'pn-1',
        accessToken: TOKEN,
        recipientId: PHONE,
        text: 'Barev',
      },
      signal(),
    );
    expect(sent.externalMessageId).toBe('wamid.ok');
    expect(calls[0]?.url).toBe('https://graph.facebook.com/v22.0/pn-1/messages');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.redirect).toBe('manual');
    expect(calls[0]?.init.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(jsonBody(calls[0])).toMatchObject({
      messaging_product: 'whatsapp',
      to: PHONE,
      type: 'text',
      text: { body: 'Barev' },
    });
  });

  it('sends Instagram DMs through /me/messages', async () => {
    const { graph, calls } = provider(() =>
      jsonResponse(200, { recipient_id: 'u-1', message_id: 'mid.ok' }),
    );
    const sent = await graph.sendTextMessage(
      {
        channelType: 'INSTAGRAM',
        accountId: 'ig-1',
        accessToken: TOKEN,
        recipientId: 'u-1',
        text: 'Hi',
      },
      signal(),
    );
    expect(sent.externalMessageId).toBe('mid.ok');
    expect(calls[0]?.url).toBe('https://graph.facebook.com/v22.0/me/messages');
  });

  it('sends a WhatsApp Utility template with ordered body parameters', async () => {
    const { graph, calls } = provider(() => jsonResponse(200, { messages: [{ id: 'wamid.tpl' }] }));
    await graph.sendWhatsAppTemplate(
      {
        phoneNumberId: 'pn-1',
        accessToken: TOKEN,
        recipientId: PHONE,
        templateName: 'appointment_reminder',
        languageCode: 'hy',
        bodyParams: ['Aura', 'Manicure', '2026-12-13', '10:00'],
      },
      signal(),
    );
    const body: unknown = jsonBody(calls[0]);
    expect(body).toMatchObject({
      type: 'template',
      template: {
        name: 'appointment_reminder',
        language: { code: 'hy' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Aura' },
              { type: 'text', text: 'Manicure' },
              { type: 'text', text: '2026-12-13' },
              { type: 'text', text: '10:00' },
            ],
          },
        ],
      },
    });
  });

  it('maps Graph errors to coarse kinds without leaking tokens, phones or Meta text', async () => {
    const cases: [number, unknown, string, boolean][] = [
      [
        400,
        { error: { code: 131047, message: `Re-engagement for ${PHONE}` } },
        'outside_window',
        false,
      ],
      [401, { error: { code: 190, message: `Invalid token ${TOKEN}` } }, 'auth', false],
      [429, { error: { code: 130429, message: 'rate' } }, 'rate_limited', true],
      [400, { error: { code: 100, message: 'bad param' } }, 'invalid_request', false],
      [503, { error: { message: 'down' } }, 'http', true],
    ];
    for (const [status, payload, kind, retryable] of cases) {
      const { graph } = provider(() => jsonResponse(status, payload));
      const err = await expectMetaError(
        graph.sendTextMessage(
          {
            channelType: 'WHATSAPP',
            accountId: 'pn-1',
            accessToken: TOKEN,
            recipientId: PHONE,
            text: 'x',
          },
          signal(),
        ),
      );
      expect(err.kind).toBe(kind);
      expect(err.retryable).toBe(retryable);
      const serialized = JSON.stringify({
        message: err.message,
        log: err.toLog(),
        stack: err.stack,
      });
      expect(serialized).not.toContain(TOKEN);
      expect(serialized).not.toContain(PHONE);
    }
  });

  it('reports a send as not accepted only when Meta provably rejected or never got it', async () => {
    const fetchFailed = (cause: object) => () => {
      throw new TypeError('fetch failed', { cause });
    };
    const html = Buffer.from('<html>Bad gateway</html>');
    const cases: [string, () => FetchResponseLike, boolean][] = [
      ['400', () => jsonResponse(400, { error: { code: 100 } }), true],
      ['401', () => jsonResponse(401, { error: { code: 190 } }), true],
      ['closed window', () => jsonResponse(400, { error: { code: 131047 } }), true],
      ['429', () => jsonResponse(429, { error: { code: 130429 } }), true],
      ['5xx with a Meta error object', () => jsonResponse(503, { error: { code: 2 } }), true],
      ['5xx with foreign JSON', () => jsonResponse(502, { message: 'bad gateway' }), false],
      ['5xx with an HTML body', () => bytesResponse(502, html), false],
      ['5xx without a body', () => bytesResponse(504, Buffer.alloc(0)), false],
      ['2xx of an unknown shape', () => jsonResponse(200, { messages: [] }), false],
      ['2xx with an unreadable body', () => bytesResponse(200, html), false],
      ['DNS failure', fetchFailed({ code: 'ENOTFOUND', syscall: 'getaddrinfo' }), true],
      ['refused', fetchFailed({ code: 'ECONNREFUSED' }), true],
      ['connect timeout', fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' }), true],
      ['unreachable', fetchFailed({ code: 'EHOSTUNREACH', syscall: 'connect' }), true],
      ['connection reset', fetchFailed({ code: 'ECONNRESET', syscall: 'read' }), false],
      ['socket closed', fetchFailed({ code: 'UND_ERR_SOCKET' }), false],
      ['headers timeout', fetchFailed({ code: 'UND_ERR_HEADERS_TIMEOUT' }), false],
      [
        'aborted by our deadline',
        () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
        false,
      ],
    ];
    for (const [label, handler, notAccepted] of cases) {
      const { graph } = provider(handler);
      const err = await expectMetaError(
        graph.sendTextMessage(
          {
            channelType: 'WHATSAPP',
            accountId: 'pn-1',
            accessToken: TOKEN,
            recipientId: PHONE,
            text: 'x',
          },
          signal(),
        ),
      );
      expect(err.notAccepted, label).toBe(notAccepted);
    }
  });

  it('rejects an unexpected success shape as invalid_response', async () => {
    const { graph } = provider(() => jsonResponse(200, { messages: [] }));
    const err = await expectMetaError(
      graph.sendTextMessage(
        {
          channelType: 'WHATSAPP',
          accountId: 'pn-1',
          accessToken: TOKEN,
          recipientId: PHONE,
          text: 'x',
        },
        signal(),
      ),
    );
    expect(err.kind).toBe('invalid_response');
  });

  it('maps a network failure / abort without embedding the request URL', async () => {
    const { graph } = provider(() => {
      throw new TypeError(
        `fetch failed for https://graph.facebook.com/v22.0/pn-1/messages?access_token=${TOKEN}`,
      );
    });
    const err = await expectMetaError(
      graph.sendTextMessage(
        {
          channelType: 'WHATSAPP',
          accountId: 'pn-1',
          accessToken: TOKEN,
          recipientId: PHONE,
          text: 'x',
        },
        signal(),
      ),
    );
    expect(err.kind).toBe('network');
    expect(err.retryable).toBe(true);
    expect(JSON.stringify(err.toLog()) + err.message).not.toContain(TOKEN);
  });

  it('refuses Instagram voice replies (WhatsApp only)', async () => {
    const { graph, calls } = provider(() => jsonResponse(200, {}));
    const err = await expectMetaError(
      graph.sendAudioMessage(
        {
          channelType: 'INSTAGRAM',
          accountId: 'ig-1',
          accessToken: TOKEN,
          recipientId: 'u-1',
          audioBuffer: Buffer.from('x'),
          mimeType: 'audio/mpeg',
        },
        signal(),
      ),
    );
    expect(err.kind).toBe('invalid_request');
    expect(calls).toHaveLength(0);
  });
});

describe('GraphMetaProvider ownership checks', () => {
  const whatsapp = { wabaId: '100', phoneNumberId: '555', accessToken: TOKEN };

  it('accepts a phone number listed by the WABA, with the token only in the header', async () => {
    const { graph, calls } = provider(() =>
      jsonResponse(200, { data: [{ id: '1' }, { id: '555' }] }),
    );
    await graph.verifyWhatsAppNumber(whatsapp, signal());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://graph.facebook.com/v22.0/100/phone_numbers?fields=id&limit=100',
    );
    expect(calls[0]?.init.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('follows pages by cursor and stops after five', async () => {
    const found = provider((url) =>
      url.includes('after=c1')
        ? jsonResponse(200, { data: [{ id: '555' }] })
        : jsonResponse(200, {
            data: [{ id: '1' }],
            paging: { cursors: { after: 'c1' }, next: 'https://attacker.example/next' },
          }),
    );
    await found.graph.verifyWhatsAppNumber(whatsapp, signal());
    expect(found.calls).toHaveLength(2);
    // The cursor is used, never the URL from the response.
    expect(found.calls[1]?.url.startsWith('https://graph.facebook.com/')).toBe(true);

    const endless = provider(() =>
      jsonResponse(200, { data: [], paging: { cursors: { after: 'x' }, next: 'https://n' } }),
    );
    const err = await expectMetaError(endless.graph.verifyWhatsAppNumber(whatsapp, signal()));
    expect(err.kind).toBe('invalid_request');
    expect(endless.calls).toHaveLength(5);
  });

  it('rejects a phone number of another WABA', async () => {
    const { graph } = provider(() => jsonResponse(200, { data: [{ id: '556' }] }));
    const err = await expectMetaError(graph.verifyWhatsAppNumber(whatsapp, signal()));
    expect(err.kind).toBe('invalid_request');
    expect(err.message).not.toContain('555');
  });

  it.each([
    ['same account', { id: 'p1', instagram_business_account: { id: 'ig1' } }, undefined, true],
    ['same account and page', { id: 'p1', instagram_business_account: { id: 'ig1' } }, 'p1', true],
    ['other page', { id: 'p1', instagram_business_account: { id: 'ig1' } }, 'p2', false],
    ['other account', { id: 'p1', instagram_business_account: { id: 'ig2' } }, 'p1', false],
    ['no linked account', { id: 'p1' }, 'p1', false],
  ])('checks the Page behind an Instagram token: %s', async (_name, page, pageId, accepted) => {
    const { graph, calls } = provider(() => jsonResponse(200, page));
    const check = graph.verifyInstagramAccount(
      { igAccountId: 'ig1', accessToken: TOKEN, ...(pageId !== undefined && { pageId }) },
      signal(),
    );
    if (accepted) await check;
    else expect((await expectMetaError(check)).kind).toBe('invalid_request');
    expect(calls[0]?.url).toBe(
      'https://graph.facebook.com/v22.0/me?fields=id,instagram_business_account',
    );
  });
});

describe('GraphMetaProvider media download (SSRF-guarded)', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const CDN = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1';

  it('looks up a WhatsApp media id, then downloads from the Meta CDN with the token', async () => {
    const { graph, calls } = provider((url) =>
      url.startsWith('https://graph.facebook.com/')
        ? jsonResponse(200, { url: CDN, mime_type: 'image/png' })
        : bytesResponse(200, PNG, { 'content-length': String(PNG.byteLength) }),
    );
    const media = await graph.downloadMedia(
      { media: { source: 'id', mediaId: 'media-1' }, accessToken: TOKEN, maxBytes: 1024 },
      signal(),
    );
    expect(media.buffer.equals(PNG)).toBe(true);
    expect(media.mimeType).toBe('image/png');
    expect(calls[1]?.url).toBe(CDN);
    expect(calls[1]?.init.redirect).toBe('manual');
    expect(calls[1]?.init.dispatcher).toBeDefined();
    expect(calls[1]?.init.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('never sends the token to pre-signed Instagram attachment URLs', async () => {
    const { graph, calls } = provider(() => bytesResponse(200, PNG));
    await graph.downloadMedia(
      {
        media: { source: 'url', url: 'https://scontent.cdninstagram.com/v/abc.png' },
        accessToken: TOKEN,
        maxBytes: 1024,
      },
      signal(),
    );
    expect(calls[0]?.init.headers.authorization).toBeUndefined();
  });

  it('blocks non-Meta hosts, http URLs and private addresses before any fetch', async () => {
    for (const url of [
      'https://evil.example.com/x.png',
      'http://lookaside.fbsbx.com/x.png',
      'https://127.0.0.1/x.png',
      'https://fbsbx.com.evil.example/x.png',
    ]) {
      const { graph, calls } = provider(() => bytesResponse(200, PNG));
      const err = await expectMetaError(
        graph.downloadMedia(
          { media: { source: 'url', url }, accessToken: TOKEN, maxBytes: 1024 },
          signal(),
        ),
      );
      expect(err.kind).toBe('blocked_media_url');
      expect(calls).toHaveLength(0);
    }
    const privateDns: ResolveFn = () => Promise.resolve([{ address: '10.0.0.5', family: 4 }]);
    const { graph, calls } = provider(() => bytesResponse(200, PNG), privateDns);
    const err = await expectMetaError(
      graph.downloadMedia(
        { media: { source: 'url', url: CDN }, accessToken: TOKEN, maxBytes: 1024 },
        signal(),
      ),
    );
    expect(err.kind).toBe('blocked_media_url');
    expect(calls).toHaveLength(0);
  });

  it('treats a redirect as a permanent block (redirect: manual)', async () => {
    const { graph } = provider(() =>
      bytesResponse(302, Buffer.alloc(0), { location: 'http://169.254.169.254/latest/meta-data' }),
    );
    const err = await expectMetaError(
      graph.downloadMedia(
        { media: { source: 'url', url: CDN }, accessToken: TOKEN, maxBytes: 1024 },
        signal(),
      ),
    );
    expect(err.kind).toBe('blocked_media_url');
    expect(err.retryable).toBe(false);
  });

  it('enforces the byte ceiling (declared and streamed)', async () => {
    const big = Buffer.alloc(4096, 1);
    const declared = provider(() => bytesResponse(200, big, { 'content-length': '4096' }));
    expect(
      (
        await expectMetaError(
          declared.graph.downloadMedia(
            { media: { source: 'url', url: CDN }, accessToken: TOKEN, maxBytes: 1024 },
            signal(),
          ),
        )
      ).kind,
    ).toBe('media_too_large');
    const streamed = provider(() => bytesResponse(200, big));
    expect(
      (
        await expectMetaError(
          streamed.graph.downloadMedia(
            { media: { source: 'url', url: CDN }, accessToken: TOKEN, maxBytes: 1024 },
            signal(),
          ),
        )
      ).kind,
    ).toBe('media_too_large');
  });

  it('allow-lists Meta CDN host suffixes exactly', () => {
    expect(isAllowedMetaMediaHost('lookaside.fbsbx.com')).toBe(true);
    expect(isAllowedMetaMediaHost('scontent-fra5-1.xx.fbcdn.net')).toBe(true);
    expect(isAllowedMetaMediaHost('mmg.whatsapp.net')).toBe(true);
    expect(isAllowedMetaMediaHost('notfbsbx.com')).toBe(false);
    expect(isAllowedMetaMediaHost('fbsbx.com.attacker.io')).toBe(false);
  });
});

describe('Meta outbound routing (24h window)', () => {
  const nowMs = Date.parse('2026-12-12T12:00:00Z');
  const hoursAgo = (h: number) => new Date(nowMs - h * 3_600_000);

  it('uses freeform inside 23.5h, a WhatsApp template outside, and falls back otherwise', () => {
    expect(
      chooseOutboundRoute({
        channelType: 'WHATSAPP',
        lastCustomerMessageAt: hoursAgo(2),
        hasTemplate: true,
        nowMs,
      }),
    ).toBe('freeform');
    expect(
      chooseOutboundRoute({
        channelType: 'WHATSAPP',
        lastCustomerMessageAt: hoursAgo(23.6),
        hasTemplate: true,
        nowMs,
      }),
    ).toBe('template');
    expect(
      chooseOutboundRoute({
        channelType: 'WHATSAPP',
        lastCustomerMessageAt: null,
        hasTemplate: false,
        nowMs,
      }),
    ).toBe('fallback');
    expect(
      chooseOutboundRoute({
        channelType: 'INSTAGRAM',
        lastCustomerMessageAt: hoursAgo(30),
        hasTemplate: true,
        nowMs,
      }),
    ).toBe('fallback');
    expect(
      chooseOutboundRoute({
        channelType: 'INSTAGRAM',
        lastCustomerMessageAt: hoursAgo(1),
        hasTemplate: false,
        nowMs,
      }),
    ).toBe('freeform');
  });

  it('maps template languages', () => {
    expect(templateLanguageCode('en')).toBe('en_US');
    expect(templateLanguageCode('hy')).toBe('hy');
    expect(templateLanguageCode('ru')).toBe('ru');
  });
});
