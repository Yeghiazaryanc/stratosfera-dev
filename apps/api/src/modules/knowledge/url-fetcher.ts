import { promises as dns, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import {
  URL_IMPORT_MAX_BYTES,
  URL_IMPORT_MAX_REDIRECTS,
  URL_IMPORT_TIMEOUT_MS,
} from '@stratosfera/shared';
import { Agent, type Dispatcher, fetch as undiciFetch } from 'undici';
import { ObjectTooLargeError, readBounded } from '../../lib/storage/object-storage';
import { isBlockedAddress, isIpLiteral } from './ip-guard';

/**
 * SSRF-hardened page fetcher for the 1-click URL import.
 *
 * Defense in depth:
 *  1. URL rules — http(s) only, no credentials, allow-listed ports, no
 *     `localhost` / internal names, no blocked IP literals.
 *  2. Pre-flight DNS — every resolved address must be public.
 *  3. Connect-time guard — the HTTP agent's own `lookup` re-resolves and
 *     re-validates, so the socket can only ever reach a validated address
 *     (defeats DNS rebinding between step 2 and the connection).
 *  4. Manual redirects (max 3), each hop re-validated from step 1.
 *  5. Hard timeout, Content-Type allow-list and a streamed byte ceiling.
 *
 * Runs strictly outside any DB transaction.
 */

export type UrlImportErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_DESTINATION'
  | 'DNS_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'HTTP_ERROR'
  | 'UNSUPPORTED_CONTENT_TYPE'
  | 'TOO_LARGE'
  | 'NETWORK_ERROR';

/** User-safe messages: never echo resolved IPs or internal details. */
export const URL_IMPORT_ERROR_MESSAGES: Readonly<Record<UrlImportErrorCode, string>> = {
  INVALID_URL: 'Enter a public http(s) website address.',
  BLOCKED_DESTINATION: 'This address is not allowed. Use a public website address.',
  DNS_FAILED: 'The website could not be found. Check the address and try again.',
  TOO_MANY_REDIRECTS: 'The website redirected too many times.',
  TIMEOUT: 'The website took too long to respond.',
  HTTP_ERROR: 'The website returned an error page.',
  UNSUPPORTED_CONTENT_TYPE: 'This address is not a web page (HTML or text).',
  TOO_LARGE: 'The page is larger than 2 MB.',
  NETWORK_ERROR: 'The website could not be reached.',
};

export class UrlImportError extends Error {
  readonly code: UrlImportErrorCode;

  constructor(code: UrlImportErrorCode, options?: { cause?: unknown }) {
    super(URL_IMPORT_ERROR_MESSAGES[code], options);
    this.name = 'UrlImportError';
    this.code = code;
  }
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** Resolves every A / AAAA record of `hostname`. */
export type ResolveFn = (hostname: string) => Promise<ResolvedAddress[]>;

/** The subset of a fetch Response the fetcher needs (undici or test fakes). */
export interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
  /**
   * Releases an unread body (undici: `ReadableStream.cancel()`), so the
   * single-connection agent is never left waiting on a redirect / error body.
   * Fakes may omit it; the body is then drained (bounded) instead.
   */
  cancel?: () => Promise<void>;
}

export interface FetchInit {
  signal: AbortSignal;
  redirect: 'manual';
  headers: Record<string, string>;
  dispatcher: Dispatcher;
}

export type FetchFn = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

export interface FetchedPage {
  /** URL after redirects. */
  finalUrl: string;
  /** Lower-cased MIME essence (`text/html`, …). */
  contentType: string;
  /** Decoded body text. */
  text: string;
  sizeBytes: number;
}

export interface UrlFetcher {
  fetchPage(rawUrl: string): Promise<FetchedPage>;
}

const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);
const ALLOWED_CONTENT_TYPES = new Set(['text/html', 'application/xhtml+xml', 'text/plain']);
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa'];
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const USER_AGENT = 'StratosferaBot/1.0 (+knowledge-import)';

export const defaultResolve: ResolveFn = async (hostname) =>
  dns.lookup(hostname, { all: true, order: 'verbatim' });

/** Pure URL rules (step 1). Returns the parsed URL. */
export function assertSafeUrl(rawUrl: string): URL {
  if (!URL.canParse(rawUrl)) throw new UrlImportError('INVALID_URL');
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlImportError('INVALID_URL');
  }
  if (url.username !== '' || url.password !== '') throw new UrlImportError('INVALID_URL');
  if (!ALLOWED_PORTS.has(url.port)) throw new UrlImportError('BLOCKED_DESTINATION');

  const host = url.hostname.toLowerCase().replace(/\.$/u, '');
  if (host === '' || host === 'localhost') throw new UrlImportError('BLOCKED_DESTINATION');
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new UrlImportError('BLOCKED_DESTINATION');
  }
  if (isIpLiteral(host)) {
    if (isBlockedAddress(host)) throw new UrlImportError('BLOCKED_DESTINATION');
  } else if (!host.includes('.')) {
    // Single-label names resolve through local search domains (intranet hosts).
    throw new UrlImportError('BLOCKED_DESTINATION');
  }
  return url;
}

/** Step 2: resolves `hostname` and rejects if ANY address is non-public. */
export async function resolvePublicAddresses(
  hostname: string,
  resolve: ResolveFn,
): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/gu, '');
  if (isIpLiteral(host)) {
    if (isBlockedAddress(host)) throw new UrlImportError('BLOCKED_DESTINATION');
    return [{ address: host, family: host.includes(':') ? 6 : 4 }];
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await resolve(host);
  } catch (err: unknown) {
    throw new UrlImportError('DNS_FAILED', { cause: err });
  }
  if (addresses.length === 0) throw new UrlImportError('DNS_FAILED');
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new UrlImportError('BLOCKED_DESTINATION');
  }
  return addresses;
}

/**
 * Step 3: `net.connect` lookup hook. Every socket the agent opens resolves
 * through here, so a rebinding DNS answer can never reach a private address.
 */
export function createGuardedLookup(resolve: ResolveFn): LookupFunction {
  return (hostname, options, callback) => {
    resolvePublicAddresses(hostname, resolve).then(
      (addresses) => {
        const wanted = options.family === 4 || options.family === 6 ? options.family : 0;
        const usable = wanted === 0 ? addresses : addresses.filter((a) => a.family === wanted);
        const first = usable[0];
        if (first === undefined) {
          callback(new UrlImportError('DNS_FAILED'), '', 0);
          return;
        }
        if (options.all === true) {
          const all: LookupAddress[] = usable.map((a) => ({
            address: a.address,
            family: a.family,
          }));
          callback(null, all);
        } else {
          callback(null, first.address, first.family);
        }
      },
      (err: unknown) => {
        callback(
          err instanceof Error ? err : new UrlImportError('NETWORK_ERROR', { cause: err }),
          '',
          0,
        );
      },
    );
  };
}

function mimeEssence(header: string | null): string {
  return header?.split(';')[0]?.trim().toLowerCase() ?? '';
}

function charsetOf(header: string | null): string | null {
  const match = /charset\s*=\s*"?([\w-]+)"?/iu.exec(header ?? '');
  return match?.[1]?.toLowerCase() ?? null;
}

/** `<meta charset>` / http-equiv sniffing in the first 2 KB (HTML only). */
function sniffMetaCharset(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 2048).toString('latin1');
  const match = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/iu.exec(head);
  return match?.[1]?.toLowerCase() ?? null;
}

export function decodeBody(bytes: Buffer, contentTypeHeader: string | null): string {
  const label =
    charsetOf(contentTypeHeader) ??
    (mimeEssence(contentTypeHeader) === 'text/plain' ? null : sniffMetaCharset(bytes)) ??
    'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch (err: unknown) {
    if (!(err instanceof RangeError)) throw err;
    // Unknown charset label → UTF-8 (lossy decoding, never throws).
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export interface UrlFetcherOptions {
  resolve?: ResolveFn;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

const defaultFetch: FetchFn = async (url, init) => {
  const res = await undiciFetch(url, init);
  const { body } = res;
  return {
    status: res.status,
    headers: res.headers,
    body,
    cancel: () => (body === null ? Promise.resolve() : body.cancel()),
  };
};

/** Upper bound read from a body we are about to abandon (fakes without `cancel`). */
const DISCARD_MAX_BYTES = 64 * 1024;

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError') &&
    !(err instanceof UrlImportError)
  );
}

/**
 * Releases a response body we will not read (redirects, errors, rejected
 * content types) before the next hop / the thrown error. Aborts and
 * already-closed streams (TypeError) are expected here; anything else
 * propagates and is mapped like any other network failure.
 */
async function discardBody(res: FetchResponseLike): Promise<void> {
  try {
    if (res.cancel !== undefined) {
      await res.cancel();
      return;
    }
    if (res.body === null) return;
    let seen = 0;
    for await (const chunk of res.body) {
      seen += chunk.byteLength;
      if (seen > DISCARD_MAX_BYTES) break;
    }
  } catch (err: unknown) {
    if (!isAbortError(err) && !(err instanceof TypeError)) throw err;
  }
}

async function rejectResponse(res: FetchResponseLike, error: UrlImportError): Promise<never> {
  await discardBody(res);
  throw error;
}

/** Finds a `UrlImportError` raised inside the agent's lookup hook (wrapped by fetch). */
function findImportError(err: unknown): UrlImportError | null {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof UrlImportError) return current;
    current = current.cause;
  }
  return null;
}

export function createUrlFetcher(options: UrlFetcherOptions = {}): UrlFetcher {
  const resolve = options.resolve ?? defaultResolve;
  const fetchFn = options.fetchFn ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? URL_IMPORT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? URL_IMPORT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? URL_IMPORT_MAX_REDIRECTS;

  async function fetchWith(agent: Agent, rawUrl: string, signal: AbortSignal) {
    let url = assertSafeUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      await resolvePublicAddresses(url.hostname, resolve);
      const res = await fetchFn(url.toString(), {
        signal,
        redirect: 'manual',
        dispatcher: agent,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        },
      });

      if (REDIRECT_STATUSES.has(res.status)) {
        // The redirect body is never read: release it before the next hop.
        await discardBody(res);
        const location = res.headers.get('location');
        if (location === null || location.trim() === '') throw new UrlImportError('HTTP_ERROR');
        if (hop >= maxRedirects) throw new UrlImportError('TOO_MANY_REDIRECTS');
        if (!URL.canParse(location, url.toString())) throw new UrlImportError('INVALID_URL');
        // Full re-validation of every hop (protocol, credentials, port, host, DNS).
        url = assertSafeUrl(new URL(location, url).toString());
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        return rejectResponse(res, new UrlImportError('HTTP_ERROR'));
      }

      const contentTypeHeader = res.headers.get('content-type');
      const contentType = mimeEssence(contentTypeHeader);
      if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
        return rejectResponse(res, new UrlImportError('UNSUPPORTED_CONTENT_TYPE'));
      }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        return rejectResponse(res, new UrlImportError('TOO_LARGE'));
      }
      if (res.body === null) throw new UrlImportError('HTTP_ERROR');

      let bytes: Buffer;
      try {
        bytes = await readBounded(res.body, maxBytes);
      } catch (err: unknown) {
        if (err instanceof ObjectTooLargeError)
          throw new UrlImportError('TOO_LARGE', { cause: err });
        throw err;
      }
      return {
        finalUrl: url.toString(),
        contentType,
        text: decodeBody(bytes, contentTypeHeader),
        sizeBytes: bytes.byteLength,
      };
    }
  }

  return {
    async fetchPage(rawUrl) {
      const agent = new Agent({
        connect: { lookup: createGuardedLookup(resolve), timeout: timeoutMs },
        connections: 1,
        pipelining: 0,
      });
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        return await fetchWith(agent, rawUrl, signal);
      } catch (err: unknown) {
        const importError = findImportError(err);
        if (importError !== null) throw importError;
        if (signal.aborted || isAbortError(err))
          throw new UrlImportError('TIMEOUT', { cause: err });
        throw new UrlImportError('NETWORK_ERROR', { cause: err });
      } finally {
        // destroy (not close): never wait on unconsumed redirect / error bodies.
        await agent.destroy();
      }
    },
  };
}
