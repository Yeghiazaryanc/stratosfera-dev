import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import { extractPageText } from '../modules/knowledge/html-extractor';
import { isBlockedAddress } from '../modules/knowledge/ip-guard';
import {
  type FetchFn,
  type FetchResponseLike,
  type ResolveFn,
  UrlImportError,
  assertSafeUrl,
  createGuardedLookup,
  createUrlFetcher,
  decodeBody,
} from '../modules/knowledge/url-fetcher';

const PUBLIC_IP = '93.184.216.34';

function chunks(parts: readonly Uint8Array[]): AsyncIterable<Uint8Array> {
  return ReadableStream.from(parts);
}

function response(
  status: number,
  headers: Record<string, string>,
  body: string | readonly Uint8Array[] = '',
): FetchResponseLike {
  return {
    status,
    headers: new Headers(headers),
    body: chunks(typeof body === 'string' ? [Buffer.from(body, 'utf8')] : body),
  };
}

function resolverFrom(table: Readonly<Record<string, string>>): ResolveFn {
  return (hostname) => {
    const address = table[hostname];
    if (address === undefined) return Promise.reject(new Error('ENOTFOUND'));
    return Promise.resolve([{ address, family: address.includes(':') ? 6 : 4 }]);
  };
}

async function importError(promise: Promise<unknown>): Promise<UrlImportError> {
  try {
    await promise;
  } catch (err: unknown) {
    if (err instanceof UrlImportError) return err;
    throw err;
  }
  throw new Error('expected a UrlImportError');
}

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fe80::1%eth0',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:8.8.8.8',
    '64:ff9b::a00:1',
    'ff02::1',
    'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111'])(
    'allows public %s',
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );
});

describe('assertSafeUrl', () => {
  it.each([
    'file:///etc/passwd',
    'ftp://example.com/x',
    'javascript:alert(1)',
    'http://user:pass@example.com/',
    'http://localhost/',
    'http://LOCALHOST./',
    'http://api.localhost/',
    'http://metadata.google.internal/',
    'http://intranet/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://example.com:22/',
    'not a url',
  ])('rejects %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(UrlImportError);
  });

  it('accepts public http(s) URLs on standard ports', () => {
    expect(assertSafeUrl('https://example.com/prices?x=1').hostname).toBe('example.com');
    expect(assertSafeUrl('http://example.com:8080/').port).toBe('8080');
    expect(assertSafeUrl(`http://${PUBLIC_IP}/`).hostname).toBe(PUBLIC_IP);
  });
});

describe('createGuardedLookup (connect-time DNS rebinding guard)', () => {
  function lookup(
    table: Readonly<Record<string, string>>,
    hostname: string,
    all: boolean,
  ): Promise<{ err: Error | null; address: string | LookupAddress[] }> {
    const guarded = createGuardedLookup(resolverFrom(table));
    return new Promise((resolve) => {
      guarded(hostname, { all }, (err, address) => {
        resolve({ err, address });
      });
    });
  }

  it('fails the connection when the name now resolves to a private address', async () => {
    const { err } = await lookup({ 'rebind.example': '127.0.0.1' }, 'rebind.example', false);
    expect(err).toBeInstanceOf(UrlImportError);
    expect(err).toMatchObject({ code: 'BLOCKED_DESTINATION' });
  });

  it('returns validated public addresses (single and all)', async () => {
    const single = await lookup({ 'ok.example': PUBLIC_IP }, 'ok.example', false);
    expect(single).toEqual({ err: null, address: PUBLIC_IP });
    const all = await lookup({ 'ok.example': PUBLIC_IP }, 'ok.example', true);
    expect(all).toEqual({ err: null, address: [{ address: PUBLIC_IP, family: 4 }] });
  });
});

describe('createUrlFetcher', () => {
  const html =
    '<html><head><title>Aura Studio</title><meta name="description" content="Beauty salon in Yerevan"><script>alert(1)</script><style>p{}</style></head>' +
    '<body><header>Top menu</header><nav>Home | About</nav><main><h1>Prices</h1><p>Women&#39;s haircut — 12 000 AMD</p><p>Gel manicure — 10 000 AMD</p></main><footer>© 2026</footer></body></html>';

  it('fetches a public page and extracts clean text', async () => {
    const fetchFn: FetchFn = () =>
      Promise.resolve(response(200, { 'content-type': 'text/html; charset=utf-8' }, html));
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({ 'aura.example': PUBLIC_IP }),
      fetchFn,
    });
    const page = await fetcher.fetchPage('https://aura.example/prices');
    expect(page.finalUrl).toBe('https://aura.example/prices');
    const extracted = extractPageText(page.text, page.contentType);
    expect(extracted.title).toBe('Aura Studio');
    expect(extracted.text).toContain("Women's haircut — 12 000 AMD");
    expect(extracted.text).toContain('Beauty salon in Yerevan');
    expect(extracted.text).not.toMatch(/alert|Top menu|Home \| About|© 2026/u);
  });

  it('blocks a hostname whose DNS answer is private (no request is made)', async () => {
    let requests = 0;
    const fetchFn: FetchFn = () => {
      requests += 1;
      return Promise.resolve(response(200, { 'content-type': 'text/html' }, html));
    };
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({ 'evil.example': '10.0.0.5' }),
      fetchFn,
    });
    const err = await importError(fetcher.fetchPage('http://evil.example/'));
    expect(err.code).toBe('BLOCKED_DESTINATION');
    expect(requests).toBe(0);
  });

  it('re-validates every redirect hop (redirect to metadata IP / private host is blocked)', async () => {
    const pages: Record<string, FetchResponseLike> = {
      'http://a.example/': response(302, { location: 'http://169.254.169.254/latest/meta-data/' }),
      'http://b.example/': response(301, { location: '//internal.example/admin' }),
    };
    const fetchFn: FetchFn = (url) => Promise.resolve(pages[url] ?? response(404, {}));
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({
        'a.example': PUBLIC_IP,
        'b.example': PUBLIC_IP,
        'internal.example': '192.168.1.10',
      }),
      fetchFn,
    });
    expect((await importError(fetcher.fetchPage('http://a.example/'))).code).toBe(
      'BLOCKED_DESTINATION',
    );
    expect((await importError(fetcher.fetchPage('http://b.example/'))).code).toBe(
      'BLOCKED_DESTINATION',
    );
  });

  it('follows up to 3 safe redirects and rejects the 4th', async () => {
    const hop = (n: number) => `http://r${String(n)}.example/`;
    const fetchFn: FetchFn = (url) => {
      const n = Number(/r(\d)/u.exec(url)?.[1]);
      return Promise.resolve(
        n < 4
          ? response(302, { location: hop(n + 1) })
          : response(200, { 'content-type': 'text/plain' }, 'done'),
      );
    };
    const table = Object.fromEntries(
      [0, 1, 2, 3, 4].map((n) => [`r${String(n)}.example`, PUBLIC_IP]),
    );
    const fetcher = createUrlFetcher({ resolve: resolverFrom(table), fetchFn });
    expect((await fetcher.fetchPage(hop(1))).finalUrl).toBe(hop(4));
    expect((await importError(fetcher.fetchPage(hop(0)))).code).toBe('TOO_MANY_REDIRECTS');
  });

  it('releases unread redirect / error / rejected bodies (single-connection agent never stalls)', async () => {
    const cancelled: string[] = [];
    const tracked = (key: string, res: FetchResponseLike): FetchResponseLike => ({
      ...res,
      cancel: () => {
        cancelled.push(key);
        return Promise.resolve();
      },
    });
    const pages: Record<string, FetchResponseLike> = {
      'http://same.example/a': tracked('302', response(302, { location: '/b' }, 'moved')),
      'http://same.example/b': tracked('404', response(404, { 'content-type': 'text/html' }, 'x')),
      'http://same.example/pdf': tracked(
        'pdf',
        response(200, { 'content-type': 'application/pdf' }, '%PDF'),
      ),
    };
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({ 'same.example': PUBLIC_IP }),
      fetchFn: (url) => Promise.resolve(pages[url] ?? response(500, {})),
    });
    expect((await importError(fetcher.fetchPage('http://same.example/a'))).code).toBe('HTTP_ERROR');
    expect((await importError(fetcher.fetchPage('http://same.example/pdf'))).code).toBe(
      'UNSUPPORTED_CONTENT_TYPE',
    );
    expect(cancelled).toEqual(['302', '404', 'pdf']);

    // Without `cancel`, the body is drained (bounded) instead of left pending.
    let pulled = 0;
    const counting: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 1_000; i++) {
          pulled++;
          yield await Promise.resolve(new Uint8Array(1024));
        }
      },
    };
    const drainOnly = createUrlFetcher({
      resolve: resolverFrom({ 'same.example': PUBLIC_IP }),
      fetchFn: () => Promise.resolve({ status: 503, headers: new Headers(), body: counting }),
    });
    expect((await importError(drainOnly.fetchPage('http://same.example/'))).code).toBe(
      'HTTP_ERROR',
    );
    expect(pulled).toBeGreaterThan(0);
    expect(pulled).toBeLessThanOrEqual(65);
  });

  it('aborts a streamed body over 2 MB and rejects an oversized Content-Length', async () => {
    const mb = new Uint8Array(1024 * 1024).fill(0x61);
    const streaming: FetchFn = () =>
      Promise.resolve(response(200, { 'content-type': 'text/html' }, [mb, mb, mb]));
    const resolve = resolverFrom({ 'big.example': PUBLIC_IP });
    expect(
      (
        await importError(
          createUrlFetcher({ resolve, fetchFn: streaming }).fetchPage('http://big.example/'),
        )
      ).code,
    ).toBe('TOO_LARGE');
    const declared: FetchFn = () =>
      Promise.resolve(
        response(200, { 'content-type': 'text/html', 'content-length': String(3 * 1024 * 1024) }),
      );
    expect(
      (
        await importError(
          createUrlFetcher({ resolve, fetchFn: declared }).fetchPage('http://big.example/'),
        )
      ).code,
    ).toBe('TOO_LARGE');
  });

  it('rejects non-HTML content types and error statuses', async () => {
    const resolve = resolverFrom({ 'x.example': PUBLIC_IP });
    const pdf: FetchFn = () =>
      Promise.resolve(response(200, { 'content-type': 'application/pdf' }, '%PDF-1.7'));
    expect(
      (
        await importError(
          createUrlFetcher({ resolve, fetchFn: pdf }).fetchPage('http://x.example/'),
        )
      ).code,
    ).toBe('UNSUPPORTED_CONTENT_TYPE');
    const notFound: FetchFn = () => Promise.resolve(response(404, { 'content-type': 'text/html' }));
    expect(
      (
        await importError(
          createUrlFetcher({ resolve, fetchFn: notFound }).fetchPage('http://x.example/'),
        )
      ).code,
    ).toBe('HTTP_ERROR');
  });

  it('times out a slow server', async () => {
    const hanging: FetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('aborted by signal', 'AbortError'));
        });
      });
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({ 'slow.example': PUBLIC_IP }),
      fetchFn: hanging,
      timeoutMs: 30,
    });
    expect((await importError(fetcher.fetchPage('http://slow.example/'))).code).toBe('TIMEOUT');
  });

  it('real undici agent: a DNS-rebinding answer at connect time is refused (no socket to 127.0.0.1)', async () => {
    let calls = 0;
    // 1st answer (pre-flight) is public, every later answer (connect time) is loopback.
    const rebinding: ResolveFn = () => {
      calls += 1;
      return Promise.resolve([{ address: calls === 1 ? PUBLIC_IP : '127.0.0.1', family: 4 }]);
    };
    const fetcher = createUrlFetcher({ resolve: rebinding, timeoutMs: 5_000 });
    const err = await importError(fetcher.fetchPage('http://rebind.example:8080/'));
    expect(err.code).toBe('BLOCKED_DESTINATION');
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('maps DNS failures to DNS_FAILED', async () => {
    const fetcher = createUrlFetcher({
      resolve: resolverFrom({}),
      fetchFn: () => Promise.reject(new Error('unreachable')),
    });
    expect((await importError(fetcher.fetchPage('http://nowhere.example/'))).code).toBe(
      'DNS_FAILED',
    );
  });
});

describe('decodeBody', () => {
  it('honours header and <meta> charsets and falls back to UTF-8', () => {
    const cp1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // "Привет"
    expect(decodeBody(cp1251, 'text/html; charset=windows-1251')).toBe('Привет');
    const meta = Buffer.concat([Buffer.from('<meta charset="windows-1251">', 'latin1'), cp1251]);
    expect(decodeBody(meta, 'text/html')).toContain('Привет');
    expect(decodeBody(Buffer.from('Բարև', 'utf8'), 'text/html; charset=bogus-label')).toBe('Բարև');
  });
});
