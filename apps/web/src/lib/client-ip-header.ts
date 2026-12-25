import { CLIENT_IP_HEADER, parseClientIp, signClientIp } from '@stratosfera/shared/server';

export interface ClientIpHeaderOptions {
  /** `EDGE_PROXY_SECRET`; undefined → nothing is signed. */
  secret: string | undefined;
  /** Only Vercel guarantees that `x-forwarded-for` was not supplied by the client. */
  trustForwardedFor: boolean;
  now: Date;
}

/**
 * Request headers for the API with the signed client IP. A header supplied by
 * the browser is always dropped. Without a trustworthy single address nothing is
 * sent, and the API falls back to the peer address it sees itself.
 */
export function withSignedClientIp(source: Headers, options: ClientIpHeaderOptions): Headers {
  const headers = new Headers(source);
  headers.delete(CLIENT_IP_HEADER);
  const { secret, trustForwardedFor, now } = options;
  if (secret === undefined || secret === '' || !trustForwardedFor) return headers;
  // Strictly one address: a list or any other text is never signed.
  const ip = parseClientIp(source.get('x-forwarded-for') ?? '');
  if (ip !== null) headers.set(CLIENT_IP_HEADER, signClientIp(ip, secret, now));
  return headers;
}
