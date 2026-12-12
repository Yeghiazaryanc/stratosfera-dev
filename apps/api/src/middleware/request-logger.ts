import type { RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../lib/logger';
import { CORRELATION_ID_HEADER } from './correlation-id';

const UPLOAD_TOKEN_PATH = /(\/knowledge\/uploads\/)[^/?#]+/;
/**
 * OAuth redirect credentials (`?code=…&state=…`) are single-use secrets; the
 * Meta webhook verify token (`hub.verify_token`) is a shared secret.
 */
const OAUTH_QUERY_PARAM = /([?&](?:code|state|hub\.verify_token|hub\.challenge)=)[^&#]*/g;

/** Signed upload tokens and OAuth codes / states are bearer credentials: never log them. */
export function redactUrl(url: string): string {
  return url.replace(UPLOAD_TOKEN_PATH, '$1[REDACTED]').replace(OAUTH_QUERY_PARAM, '$1[REDACTED]');
}

export function requestLoggerMiddleware(logger: Logger): RequestHandler {
  return pinoHttp({
    logger,
    // correlationIdMiddleware runs first and sets the response header.
    genReqId: (_req, res) => {
      const id = res.getHeader(CORRELATION_ID_HEADER);
      if (typeof id !== 'string') {
        throw new Error(
          'correlationIdMiddleware must be registered before requestLoggerMiddleware',
        );
      }
      return id;
    },
    customProps: (req) => ({ correlationId: req.id }),
    serializers: {
      req: (req: { url?: unknown }) => {
        if (typeof req.url === 'string') req.url = redactUrl(req.url);
        return req;
      },
    },
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    autoLogging: {
      ignore: (req) => req.url === '/health/live',
    },
  });
}
