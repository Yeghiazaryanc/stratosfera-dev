import { CLIENT_IP_HEADER, parseClientIp, verifyClientIp } from '@stratosfera/shared/server';
import type { RequestHandler } from 'express';
import type { Logger } from '../lib/logger';

export interface ClientIpOptions {
  /** `EDGE_PROXY_SECRET`; `null` → the header is ignored (local development). */
  secret: string | null;
  now: () => Date;
  logger: Logger;
}

/**
 * Sets `req.clientIp`: the address signed by the web tier, or the direct peer's
 * (`req.ip`, see `trust proxy`) when there is no valid signature. A caller that
 * reaches the API directly is therefore always limited by its own address.
 */
export function clientIpMiddleware({ secret, now, logger }: ClientIpOptions): RequestHandler {
  return (req, _res, next) => {
    const header = req.get(CLIENT_IP_HEADER);
    let signed: string | null = null;
    if (secret !== null && header !== undefined) {
      signed = verifyClientIp(header, secret, now());
      if (signed === null) {
        logger.warn(
          { event: 'security.client_ip_signature_invalid', correlationId: req.correlationId },
          'client IP header rejected; using the direct peer address',
        );
      }
    }
    req.clientIp = signed ?? parseClientIp(req.ip ?? '');
    next();
  };
}
